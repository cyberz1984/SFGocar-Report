import { z } from 'zod';

export const operatorSchema = z.enum([
  '=',
  '!=',
  '>',
  '>=',
  '<',
  '<=',
  'LIKE',
  'IN',
  'NOT IN',
  'CONTAINS',
  'STARTS_WITH',
  'ENDS_WITH',
  'IS NULL',
  'IS NOT NULL'
]);

export const logicalOperatorSchema = z.enum(['AND', 'OR']);

const scalarValueSchema = z.union([z.string(), z.number(), z.boolean()]);
const valueSchema = z.union([scalarValueSchema, z.array(scalarValueSchema)]);

const filterSchema = z.object({
  field: z.string().min(1),
  operator: operatorSchema,
  value: valueSchema.optional(),
  logicalOperator: logicalOperatorSchema.default('AND'),
  openParen: z.number().int().min(0).max(4).default(0),
  closeParen: z.number().int().min(0).max(4).default(0)
});

const datasetSchema = z.object({
  datasetId: z.string().min(1).optional(),
  name: z.string().min(1).optional(),
  objectName: z.string().min(1),
  fields: z.array(z.string().min(1)).min(1),
  filters: z.array(filterSchema).default([]),
  limit: z.number().int().positive().max(2000).default(200),
  orderBy: z
    .object({
      field: z.string().min(1),
      direction: z.enum(['ASC', 'DESC']).default('ASC')
    })
    .optional()
});

const legacyRunReportSchema = datasetSchema;
const multiRunReportSchema = z.object({
  datasets: z.array(datasetSchema).min(1)
});

export const runReportSchema = z.union([legacyRunReportSchema, multiRunReportSchema]);

export type ReportFilterInput = z.infer<typeof filterSchema>;
export type ReportDatasetInput = z.infer<typeof datasetSchema>;
export type RunReportInput = z.infer<typeof runReportSchema>;

export const reportSuggestionSchema = z.object({
  objectNames: z.array(z.string().min(1)).min(1)
});

export type ReportSuggestionInput = z.infer<typeof reportSuggestionSchema>;
