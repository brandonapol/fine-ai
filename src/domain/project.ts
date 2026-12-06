import { z } from "zod";
import { httpUrlSchema } from "./decision.js";

export type Project = {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly webhookUrl: string | null;
  readonly webhookSecret: string;
  readonly createdAt: string;
  readonly updatedAt: string;
};

export const slugSchema = z
  .string()
  .trim()
  .min(1)
  .max(60)
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "Use lowercase letters, digits, and single dashes");

export const slugify = (name: string): string =>
  name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/, "");

export const newProjectSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    slug: z.string().trim().max(60).optional(),
  })
  .transform((input) => ({
    name: input.name,
    slug: input.slug === undefined || input.slug === "" ? slugify(input.name) : input.slug,
  }))
  .pipe(z.object({ name: z.string(), slug: slugSchema }));

export const webhookConfigSchema = z.object({
  webhookUrl: z
    .string()
    .trim()
    .transform((value) => (value === "" ? null : value))
    .pipe(httpUrlSchema.nullable()),
});

export type NewProjectInput = z.infer<typeof newProjectSchema>;
