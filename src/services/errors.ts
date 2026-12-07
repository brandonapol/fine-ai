import type { z } from "zod";

export type Issue = { readonly path: string; readonly message: string };

export type ServiceError =
  | { readonly kind: "validation"; readonly message: string; readonly issues: readonly Issue[] }
  | { readonly kind: "not_found"; readonly message: string }
  | { readonly kind: "conflict"; readonly message: string }
  | { readonly kind: "forbidden"; readonly message: string };

export const validationError = (error: z.ZodError): ServiceError => ({
  kind: "validation",
  message: "Request did not pass validation",
  issues: error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })),
});

export const invalid = (path: string, message: string): ServiceError => ({
  kind: "validation",
  message,
  issues: [{ path, message }],
});

export const notFound = (what: string): ServiceError => ({
  kind: "not_found",
  message: `${what} not found`,
});

export const conflict = (message: string): ServiceError => ({ kind: "conflict", message });

export const httpStatus = (error: ServiceError): 400 | 403 | 404 | 409 => {
  switch (error.kind) {
    case "validation":
      return 400;
    case "forbidden":
      return 403;
    case "not_found":
      return 404;
    case "conflict":
      return 409;
  }
};
