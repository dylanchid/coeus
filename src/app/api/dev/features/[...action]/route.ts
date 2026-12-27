import { handleDevFeatures } from '@/lib/verification/devRoutes.server';
import { instrument, requestCorrelationId } from '@/lib/serverLog';
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
async function handle(request: Request, context: { params: Promise<{ action: string[] }> }) {
  return instrument({ route: 'dev.features', operation: request.method, correlationId: requestCorrelationId(request) },
    async () => handleDevFeatures(request,(await context.params).action));
}
export { handle as GET, handle as POST };
