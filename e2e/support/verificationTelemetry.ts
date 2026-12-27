import type { Page } from '@playwright/test';
import type { TelemetryInput } from '../../src/lib/verification/storeTypes';
/** Explicit disposal prevents one test's events leaking into the next attachment. */
export function collectTelemetry(page: Page) {
  const events: Omit<TelemetryInput, 'targetId' | 'viewport'>[] = [];
  const pageerror = (error: Error) => events.push({ kind: 'pageerror', message: error.message, stack: error.stack, route: page.url() });
  const consoleMessage = (message: import('@playwright/test').ConsoleMessage) => {
    if (message.type() === 'error') events.push({ kind: 'console_error', message: message.text(), route: page.url() });
  };
  const response = (response: import('@playwright/test').Response) => {
    if (response.status() >= 400) events.push({ kind: response.status() >= 500 ? 'http_5xx' : 'http_4xx', message: `HTTP ${response.status()} ${response.url()}`, url: response.url(), statusCode: response.status(), route: page.url() });
  };
  const failed = (request: import('@playwright/test').Request) => {
    const message = request.failure()?.errorText ?? 'Request failed';
    if (!message.includes('ERR_ABORTED')) events.push({ kind: 'request_failed', message, url: request.url(), route: page.url() });
  };
  page.on('pageerror', pageerror); page.on('console', consoleMessage); page.on('response', response); page.on('requestfailed', failed);
  return { events, dispose() { page.off('pageerror', pageerror); page.off('console', consoleMessage); page.off('response', response); page.off('requestfailed', failed); } };
}
