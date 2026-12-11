import { BadRequestException, Injectable } from "@nestjs/common";
import jsonLogic from "json-logic-js";
import { z } from "zod";
import type { Processor, ResolvedProcessor } from "@govtech-bb/form-types";
import { resolvedProcessorSchema, v2 } from "@govtech-bb/form-types";
import {
  type ExpressionContext,
  evaluateExpression,
  Missing,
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
   * value fails the check, except a blank email subject expression (#239).
   * The listener passes `readBackV2`'s context, which a submit-time caller
   * such as payment (#21) can build the same way.
   */
  resolveProcessorsV2(
    processors: readonly { type: string }[],
    context: ExpressionContext,
  ): (v2.ResolvedProcessor | Error)[] {
    return processors.map((p, i) => {
      try {
        return checked(
          v2.resolvedProcessorSchema,
          evaluateV2(p as v2.Processor, context, i),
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
 * Evaluates the fields processors.ts types as expressions. A Missing or
 * Invalid value fails the check. An email `subject` expression that is
 * Missing, empty or only whitespace is dropped, so the handler sends its
 * default subject (#239); a literal is sent as typed, as in v1. An Invalid
 * subject, or one that isn't text, fails. So does a header value HTTP can't
 * carry unchanged: the schema holds the rule a literal is checked against
 * when the definition is saved (#225).
 *
 * An email's expression recipient, such as the textbook grant's lookup on
 * the school, becomes the address it picks, which the handler sends as a
 * fixed one: the MDA summary, with uploads, as v1 sends it (#247). It must
 * be one email address, or the entry fails. A definition whose recipient
 * reads an answer is refused when it loads (#240), and the listener refuses
 * one again. The bare `{ answer }` receipt, `departmentEmail` and `contact`
 * are the handler's to read.
 */
function evaluateV2(
  p: v2.Processor,
  context: ExpressionContext,
  i: number,
): unknown {
  const value = (expression: v2.Expression) =>
    evaluateExpression(expression, context);
  switch (p.type) {
    case "webhook": {
      const { headers } = p.config;
      if (!headers) return p;
      return {
        ...p,
        config: {
          ...p.config,
          headers: Object.fromEntries(
            Object.entries(headers).map(([name, e]) => [name, value(e)]),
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
      const { recipient, subject } = p.config;
      const config = { ...p.config };
      if (v2.isExpressionRecipient(recipient)) {
        const address = value(recipient);
        // Never the value in the message: it can be any text.
        if (!z.email().safeParse(address).success)
          throw new BadRequestException(
            `Processor[${i}] (email) failed post-resolution validation: config.recipient doesn't resolve to one email address`,
          );
        config.recipient = address as string;
      }
      if (subject !== undefined) {
        const text = value(subject);
        const blank =
          text === Missing || (typeof text === "string" && !text.trim());
        if (typeof subject === "object" && blank) delete config.subject;
        else config.subject = text as string;
      }
      return { ...p, config };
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
