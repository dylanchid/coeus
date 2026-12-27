import "server-only";

import { after } from "next/server";
import { createFeedGetHandler, createFeedPostHandler } from "@/lib/feeds/feedApi";
import { consumeFeedRefreshBudget, consumeUnauthFeedMissBudget } from "@/lib/feeds/feedRefreshGuard.server";
import { fetchFeeds } from "@/lib/feeds/feeds.server";
import { instrument, requestCorrelationId } from "@/lib/serverLog";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const dependencies = {
  fetchFeeds: (options: Parameters<typeof fetchFeeds>[0]) =>
    fetchFeeds({ ...options, scheduleBackground: (task) => after(task) }),
  consumeRefreshBudget: consumeFeedRefreshBudget,
  consumeUnauthMissBudget: consumeUnauthFeedMissBudget,
};

const getHandler = createFeedGetHandler(dependencies);
const postHandler = createFeedPostHandler(dependencies);

export function GET(request: Request): Promise<Response> {
  return instrument({ route: "feeds", operation: "GET", correlationId: requestCorrelationId(request) }, () => getHandler(request));
}
export function POST(request: Request): Promise<Response> {
  return instrument({ route: "feeds", operation: "POST", correlationId: requestCorrelationId(request) }, () => postHandler(request));
}
