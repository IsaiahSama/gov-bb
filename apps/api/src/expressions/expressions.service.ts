import { BadRequestException, Injectable } from "@nestjs/common";
import jsonLogic from "json-logic-js";
import type { z } from "zod";
import type { Processor, ResolvedProcessor } from "@govtech-bb/form-types";
import { resolvedProcessorSchema, v2 } from "@govtech-bb/form-types";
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
   * A v2 submission's processors, each checked against v2's
   * `resolvedProcessorSchema`, which pairs a webhook's API key with its
   * endpoint (#208). v2 expressions (#68) aren't evaluated yet, so a
   * processor holding one, such as an answer-dependent header, fails here.
   */
  resolveProcessorsV2(
    processors: readonly { type: string }[],
  ): v2.ResolvedProcessor[] {
    return processors.map((p, i) =>
      checked(v2.resolvedProcessorSchema, p, i, p.type),
    );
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
