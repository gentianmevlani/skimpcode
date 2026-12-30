// @ts-nocheck
import { z } from 'zod';

/** Governed expression roots shared by landing, access, and workspace surfaces. */
export const ExpressionRootIdSchema = z.enum([
  'command-canvas',
  'editorial-dossier',
  'spatial-field',
]);

export type ExpressionRootId = z.infer<typeof ExpressionRootIdSchema>;

export const SurfaceExpressionPlanSchema = z.discriminatedUnion('rootId', [
  z
    .object({
      rootId: z.literal('command-canvas'),
      landing: z
        .object({
          topology: z.literal('live-surface'),
          smoothScroll: z.literal('lenis'),
        })
        .strict(),
      login: z
        .object({
          topology: z.literal('split-checkpoint'),
        })
        .strict(),
      dashboard: z
        .object({
          topology: z.literal('command-workbench'),
          navigation: z.literal('left-rail'),
          primaryView: z.literal('queue-inspector'),
        })
        .strict(),
      interaction: z.literal('assemble-inspect'),
    })
    .strict(),
  z
    .object({
      rootId: z.literal('editorial-dossier'),
      landing: z
        .object({
          topology: z.literal('dossier-chapters'),
          smoothScroll: z.literal('lenis'),
        })
        .strict(),
      login: z
        .object({
          topology: z.literal('access-sheet'),
        })
        .strict(),
      dashboard: z
        .object({
          topology: z.literal('editorial-ledger'),
          navigation: z.literal('top-nav'),
          primaryView: z.literal('ledger-report'),
        })
        .strict(),
      interaction: z.literal('reveal-accumulate'),
    })
    .strict(),
  z
    .object({
      rootId: z.literal('spatial-field'),
      landing: z
        .object({
          topology: z.literal('spatial-field'),
          smoothScroll: z.literal('lenis'),
        })
        .strict(),
      login: z
        .object({
          topology: z.literal('spatial-threshold'),
        })
        .strict(),
      dashboard: z
        .object({
          topology: z.literal('spatial-workspace'),
          navigation: z.literal('dock'),
          primaryView: z.literal('field-inspector'),
        })
        .strict(),
      interaction: z.literal('explore-focus'),
    })
    .strict(),
]);

export type SurfaceExpressionPlan = z.infer<typeof SurfaceExpressionPlanSchema>;
