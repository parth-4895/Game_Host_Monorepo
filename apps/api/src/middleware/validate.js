// Validates part of a request against a zod schema and replaces it with the
// parsed (defaults applied, unknown keys stripped) value.
//
//   router.post('/', validate({ body: CreateSchema }), handler)

/**
 * @param {{ body?: import('zod').ZodTypeAny, query?: import('zod').ZodTypeAny, params?: import('zod').ZodTypeAny }} schemas
 */
export function validate(schemas) {
  return (req, res, next) => {
    for (const part of ["params", "query", "body"]) {
      const schema = schemas[part];
      if (!schema) continue;
      const result = schema.safeParse(req[part] ?? {});
      if (!result.success) {
        return res.status(400).json({
          error: "Invalid request",
          code: "VALIDATION_FAILED",
          issues: result.error.issues.map((i) => ({ path: [part, ...i.path].join("."), message: i.message })),
        });
      }
      // Express 5 makes req.query a getter; store parsed values alongside.
      req.valid = { ...req.valid, [part]: result.data };
    }
    next();
  };
}
