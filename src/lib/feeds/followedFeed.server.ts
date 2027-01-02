// This reader takes an injected client so unit tests can exercise its PostgREST queries.
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  combineFollowedFeed,
  type FollowedFeedCandidate,
  type FollowedFeedPage,
} from "./followedFeed.ts";
import { isListable, VISIBILITIES, type Visibility } from "../visibility.ts";
import { readAllPages } from "../pagedRead.ts";

export type { FollowedFeedItem, FollowedFeedPage } from "./followedFeed.ts";

/**
 * The server reader behind the Discover "Following" view. It fetches published
 * collections from people the viewer follows and hands them to
 * combineFollowedFeed() (followedFeed.ts), which owns the visibility cut and
 * ordering.
 */
export interface FollowedFeedReader {
  listFollowedPeopleContent(viewerId: string, limit: number, offset: number): Promise<FollowedFeedPage>;
}

const MAX_FOLLOWED_FEED_PAGE_SIZE = 50;

export class SupabaseFollowedFeedReader implements FollowedFeedReader {
  private readonly supabase: SupabaseClient;

  constructor(supabase: SupabaseClient) {
    this.supabase = supabase;
  }

  async listFollowedPeopleContent(viewerId: string, limit: number, offset: number): Promise<FollowedFeedPage> {
    const boundedLimit = Math.min(Math.max(Math.trunc(limit), 1), MAX_FOLLOWED_FEED_PAGE_SIZE);
    const boundedOffset = Math.max(Math.trunc(offset), 0);

    const follows = await readAllPages((from, to) => this.supabase
      .from("profile_follows")
      .select("followee_id")
      .eq("follower_id", viewerId)
      .order("followee_id")
      .range(from, to));
    const followeeIds = (follows as { followee_id: string }[]).map((row) => row.followee_id);
    // No follows → no content query at all.
    if (!followeeIds.length) return { items: [], hasMore: false };

    const viewer = { kind: "follower", id: viewerId } as const;
    const visibilities = VISIBILITIES.filter((visibility) => isListable(visibility, viewer));
    // Filter before applying the offset and fetch one extra row for hasMore.
    const collections = await this.collectionCandidates(
      followeeIds, visibilities, boundedOffset, boundedOffset + boundedLimit,
    );
    return combineFollowedFeed(collections, viewer, boundedLimit, 0);
  }

  private async collectionCandidates(
    ownerIds: string[], visibilities: Visibility[], from: number, to: number,
  ): Promise<FollowedFeedCandidate[]> {
    const { data, error } = await this.supabase
      .from("collection_publications")
      .select("id,slug,name,description,curator_note,attribution,visibility,published_at,collection_publication_items(count)")
      .in("owner_id", ownerIds)
      .in("visibility", visibilities)
      .is("unpublished_at", null)
      .order("published_at", { ascending: false })
      .order("id", { ascending: true })
      .range(from, to);
    if (error) throw error;
    return ((data ?? []) as Record<string, unknown>[]).map((row) => ({
      visibility: row.visibility as Visibility,
      item: {
        kind: "collection",
        publishedAt: String(row.published_at),
        publicationId: String(row.id),
        slug: String(row.slug),
        name: String(row.name),
        description: String(row.description ?? ""),
        curatorNote: String(row.curator_note ?? ""),
        attribution: String(row.attribution ?? ""),
        itemCount: embeddedCount(row.collection_publication_items),
      },
    }));
  }

}

function embeddedCount(value: unknown): number {
  if (Array.isArray(value) && value.length && typeof value[0] === "object" && value[0]) {
    const count = (value[0] as { count?: unknown }).count;
    return typeof count === "number" ? count : 0;
  }
  return 0;
}
