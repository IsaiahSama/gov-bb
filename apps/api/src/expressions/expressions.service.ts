import { BadRequestException, Injectable } from "@nestjs/common";
import jsonLogic from "json-logic-js";
import type { z } from "zod";
import type { Processor, ResolvedProcessor } from "@govtech-bb/form-types";
import { resolvedProcessorSchema, v2 } from "@govtech-bb/form-types";
import {
  type ExpressionContext,
  Invalid,
  evaluateExpression,
} from "@govtech-bb/form-runtime";
import {
  resolveConfig,
  registerOperations,
  ResolutionContext,
} from "@govtech-bb/expressions";

let opsRegistered = false;

@Injectable()
export class ExpressionsService {
  constructor() {
    if (!opsRegistered) {
      registerOperations(jsonLogic);
      opsRegistered = true;
    }
  }

  resolveConfig(
    config: Record<string, unknown>,
    ctx: ResolutionContext,
  ): Record<string, unknown> {
    return resolveConfig(config, ctx);
  }

  /**
   * Resolves each processor's config against `ctx`, then validates the result
   * against `resolvedProcessorSchema`. A rule whose output violates the
   * resolved-time shape (e.g. amount → "abc") fails here with a typed Zod
   * error instead of crashing inside the processor.
   */
  resolveProcessors(
    processors: readonly Processor[],
    ctx: ResolutionContext,
  ): ResolvedProcessor[] {
    return processors.map((p, i) => {
      const resolved = {
        ...p,
        config: resolveConfig(p.config as Record<string, unknown>, ctx),
      };
      return checked(resolvedProcessorSchema, resolved, i, p.type);
    });
  }

  /**
   * A v2 submission's processors with their expressions (#68) evaluated in
   * `context`, then each checked against v2's `resolvedProcessorSchema`,
   * which also pairs a webhook's API key with its endpoint (#208). Every
   * entry keeps its index. One that can't be evaluated or fails the check is
   * an Error in its place, so it fails alone (#218); a Missing or Invalid
   * value fails the check. The listener passes `readBackV2`'s context, which
   * a submit-time caller such as payment (#21) can build the same way.
   */
  resolveProcessorsV2(
    processors: readonly { type: string }[],
    context: ExpressionContext,
  ): (v2.ResolvedProcessor | Error)[] {
    return processors.map((p, i) => {
      try {
        return checked(
          v2.resolvedProcessorSchema,
          evaluateV2(p as v2.Processor, context),
          i,
          p.type,
        );
      } catch (err) {
        return err as Error;
      }
    });
  }
}

/**
 * Evaluates the fields processors.ts types as expressions. An email's
 * expression recipient is left as it is, so it still fails the check: an
 * answer-derived address would get the MDA summary (owner question on #218).
 * A Missing or Invalid value fails the check, an optional `subject` too.
 */
function evaluateV2(p: v2.Processor, context: ExpressionContext): unknown {
  const value = (expression: v2.Expression) =>
    evaluateExpression(expression, context);
  // The HTTP client strips CR and LF from a header and drops characters above
  // U+00FF, so a value holding one would be sent altered: Invalid instead.
  const header = (expression: v2.Expression) => {
    const result = value(expression);
    return typeof result === "string" &&
      [...result].some(
        (c) => c === "\r" || c === "\n" || (c.codePointAt(0) ?? 0) > 0xff,
      )
      ? Invalid
      : result;
  };
  switch (p.type) {
    case "webhook": {
      const { headers } = p.config;
      if (!headers) return p;
      return {
        ...p,
        config: {
          ...p.config,
          headers: Object.fromEntries(
            Object.entries(headers).map(([name, e]) => [name, header(e)]),
          ),
        },
      };
    }
    case "payment": {
      const { paymentCode, amount, description, customerEmail, customerName } =
        p.config;
      return {
        ...p,
        config: {
          ...p.config,
          paymentCode: value(paymentCode),
          amount: value(amount),
          description: value(description),
          customerEmail: value(customerEmail),
          customerName: value(customerName),
        },
      };
    }
    case "email": {
      const { subject } = p.config;
      if (subject === undefined) return p;
      return { ...p, config: { ...p.config, subject: value(subject) } };
    }
    default:
      return p;
  }
}

function checked<T>(
  schema: z.ZodType<T>,
  resolved: unknown,
  i: number,
  type: string,
): T {
  const parsed = schema.safeParse(resolved);
  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
      .join("; ");
    throw new BadRequestException(
      `Processor[${i}] (${type}) failed post-resolution validation: ${detail}`,
    );
  }
  return parsed.data;
}
