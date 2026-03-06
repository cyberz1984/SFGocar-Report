import type { FastifyInstance } from 'fastify';
import { reportSuggestionSchema, runReportSchema } from './report.schema.js';
import { runMultiReport } from './report.service.js';
import { generateSuggestions } from './suggestion.service.js';

export async function reportsRoutes(app: FastifyInstance): Promise<void> {
  app.post('/run', async (request, reply) => {
    const parsed = runReportSchema.safeParse(request.body);

    if (!parsed.success) {
      return reply.status(400).send({
        message: 'Payload de reporte inválido.',
        errors: parsed.error.flatten().fieldErrors
      });
    }

    try {
      const datasets = 'datasets' in parsed.data ? parsed.data.datasets : [parsed.data];
      const result = await runMultiReport(datasets);

      if (!('datasets' in parsed.data)) {
        const first = result.datasets[0];
        return {
          soql: first.soql,
          totalSize: first.totalSize,
          done: first.done,
          records: first.records
        };
      }

      return result;
    } catch (error) {
      app.log.error(error);
      return reply.status(400).send({
        message: error instanceof Error ? error.message : 'No se pudo ejecutar el reporte.'
      });
    }
  });

  app.post('/suggestions', async (request, reply) => {
    const parsed = reportSuggestionSchema.safeParse(request.body);

    if (!parsed.success) {
      return reply.status(400).send({
        message: 'Payload de sugerencias inválido.',
        errors: parsed.error.flatten().fieldErrors
      });
    }

    try {
      const suggestions = await generateSuggestions(parsed.data.objectNames);
      return {
        objectCount: parsed.data.objectNames.length,
        suggestions
      };
    } catch (error) {
      app.log.error(error);
      return reply.status(500).send({
        message: error instanceof Error ? error.message : 'No se pudieron generar sugerencias.'
      });
    }
  });
}
