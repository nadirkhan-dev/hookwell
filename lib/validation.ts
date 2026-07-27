import { z } from "zod";
import { HTTP_METHODS } from "./types";

/** Request-body and query schemas shared by the API routes (FR-O3, T8). */

export const createEndpointSchema = z.object({
  name: z.string().trim().min(1, "name is required").max(80, "name must be 80 characters or fewer"),
  /** Optional: falls back to the caller's sole project (lib/project-context.ts). */
  projectId: z.string().trim().min(1).max(64).optional(),
});

const absoluteHttpUrl = z
  .string()
  .trim()
  .min(1)
  .refine(
    (value) => {
      try {
        const url = new URL(value);
        return url.protocol === "http:" || url.protocol === "https:";
      } catch {
        return false;
      }
    },
    { message: "must be an absolute http(s) URL" },
  );

export const updateEndpointSchema = z
  .object({
    name: z.string().trim().min(1).max(80).optional(),
    forwardUrl: absoluteHttpUrl.nullable().optional(),
  })
  .refine((value) => value.name !== undefined || value.forwardUrl !== undefined, {
    message: "provide at least one of name or forwardUrl",
  });

export const replaySchema = z.object({
  targetUrl: absoluteHttpUrl,
});

/**
 * Sign-in accepts either a legacy admin token or an email and password. Modelled
 * as a union so a request cannot arrive as a confusing half of each.
 */
export const loginSchema = z.union([
  z.object({
    token: z.string().min(1, "token is required"),
    email: z.undefined().optional(),
    password: z.undefined().optional(),
  }),
  z.object({
    token: z.undefined().optional(),
    email: z.string().trim().email("enter a valid email address"),
    password: z.string().min(1, "password is required"),
  }),
]);

export const emailSchema = z.string().trim().email("enter a valid email address").max(200);

export const signupSchema = z.object({
  name: z.string().trim().min(1, "name is required").max(80),
  email: emailSchema,
  password: z.string().min(1, "password is required").max(200),
  organizationName: z.string().trim().min(1).max(80).optional(),
});

export const profileSchema = z
  .object({
    name: z.string().trim().min(1).max(80).optional(),
    email: emailSchema.optional(),
  })
  .refine((value) => value.name !== undefined || value.email !== undefined, {
    message: "provide at least one of name or email",
  });

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1).optional(),
  newPassword: z.string().min(1).max(200),
});

export const forgotPasswordSchema = z.object({ email: emailSchema });

export const resetPasswordSchema = z.object({
  token: z.string().min(10).max(200),
  password: z.string().min(1).max(200),
});

export const createAlertRuleSchema = z.object({
  projectId: z.string().trim().min(1).max(64).optional(),
  endpointId: z.string().trim().min(1).max(64).nullable().optional(),
  type: z.enum(["delivery_failure", "error_rate", "endpoint_down", "security"]),
  threshold: z.number().min(0).max(100_000).optional(),
  windowMinutes: z.number().int().min(1).max(10_080).optional(),
  minSample: z.number().int().min(1).max(10_000).optional(),
  cooldownMinutes: z.number().int().min(0).max(10_080).optional(),
  channelIds: z.array(z.string().min(1).max(64)).max(20).optional(),
});

export const updateAlertRuleSchema = z.object({
  endpointId: z.string().trim().min(1).max(64).nullable().optional(),
  threshold: z.number().min(0).max(100_000).optional(),
  windowMinutes: z.number().int().min(1).max(10_080).optional(),
  minSample: z.number().int().min(1).max(10_000).optional(),
  cooldownMinutes: z.number().int().min(0).max(10_080).optional(),
  channelIds: z.array(z.string().min(1).max(64)).max(20).optional(),
  isActive: z.boolean().optional(),
});

const channelScope = z.enum(["project", "organization"]).default("project");

export const createChannelSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("slack"),
    name: z.string().trim().min(1).max(80),
    webhookUrl: z.string().trim().url("enter the Slack incoming-webhook URL"),
    projectId: z.string().trim().min(1).max(64).optional(),
    scope: channelScope,
  }),
  z.object({
    type: z.literal("email"),
    name: z.string().trim().min(1).max(80),
    to: emailSchema,
    projectId: z.string().trim().min(1).max(64).optional(),
    scope: channelScope,
  }),
]);

export const createKeySchema = z.object({
  name: z.string().trim().min(1, "name is required").max(80),
  scopes: z
    .array(
      z.enum([
        "endpoints:read",
        "endpoints:write",
        "requests:read",
        "requests:write",
        "analytics:read",
        "projects:read",
      ]),
    )
    .min(1, "choose at least one scope"),
  projectId: z.string().trim().min(1).max(64).optional(),
  expiresAt: z.string().datetime().optional(),
});

export const rotateKeySchema = z.object({
  graceHours: z.number().int().min(0).max(720).optional(),
});

export const createOrgSchema = z.object({
  name: z.string().trim().min(1, "name is required").max(80),
});

export const createProjectSchema = z.object({
  name: z.string().trim().min(1, "name is required").max(80),
});

export const inviteSchema = z.object({
  email: emailSchema,
  role: z.enum(["owner", "admin", "developer", "viewer"]),
});

export const changeRoleSchema = z.object({
  role: z.enum(["owner", "admin", "developer", "viewer"]),
});

export const historyQuerySchema = z.object({
  method: z.enum(HTTP_METHODS).optional(),
  q: z.string().trim().min(1).max(200).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  before: z.string().min(1).max(200).optional(),
});

export type CreateEndpointInput = z.infer<typeof createEndpointSchema>;
export type UpdateEndpointInput = z.infer<typeof updateEndpointSchema>;
export type HistoryQueryInput = z.infer<typeof historyQuerySchema>;
