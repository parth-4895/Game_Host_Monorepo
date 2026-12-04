import { z } from "zod";
export const PublicReleaseSchema=z.object({
  descriptorVersion:z.literal(1),releaseId:z.string().uuid(),gameId:z.string().uuid(),version:z.string(),
  releaseHash:z.string().regex(/^[a-f0-9]{64}$/),executionModel:z.enum(['sync_state','sync_tick','async','singleplayer']),sdkVersion:z.string(),
  client:z.object({entryUrl:z.string().url(),sha256:z.string().regex(/^[a-f0-9]{64}$/)}).strict(),
  sandboxPermissions:z.object({allowForms:z.boolean(),allowPopups:z.boolean(),allowSameOrigin:z.boolean()}).strict(),
}).strict();
