import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { parseArchiveCollection, parseArchiveItem } from "../archive/archiveValidation.ts";
import {
  derivePublicationSnapshot,
  filterFollowedCollections,
  parsePublicationSnapshot,
  proposeSlug,
  slugWithSuffix,
  type CollectionPublication,
  type CollectionPublicationSummary,
  type PublishCollectionRequest,
} from "./collectionPublication.ts";
import { actorCanReachTarget } from "../conversations/conversation.ts";
import {
  CollectionForbiddenError,
  CollectionNotFoundError,
  SlugExhaustedError,
} from "./collectionPublicationErrors.ts";
import { readAllPages } from "../pagedRead.ts";
import type { Visibility } from "../visibility.ts";

export { CollectionForbiddenError, CollectionNotFoundError, SlugExhaustedError };

const MAX_SLUG_ATTEMPTS = 5;
const UNIQUE_VIOLATION = "23505";
const MAX_DISCOVER_PAGE_SIZE = 50;
const IN_CHUNK_SIZE = 200;

function extractItemCount(row: Record<string, unknown>): number {
  const rel = row.collection_publication_items;
  if (Array.isArray(rel) && rel.length > 0 && typeof rel[0] === "object" && rel[0] !== null) {
    return Number((rel[0] as { count?: unknown }).count ?? 0);
  }
  return 0;
}

function toSummary(entry: Record<string, unknown>): CollectionPublicationSummary {
  return {
    id: String(entry.id),
    slug: String(entry.slug),
    name: String(entry.name),
    description: String(entry.description ?? ""),
    curatorNote: String(entry.curator_note ?? ""),
    attribution: String(entry.attribution ?? ""),
    publishedAt: String(entry.published_at),
    updatedAt: String(entry.updated_at),
    itemCount: extractItemCount(entry),
  };
}

export interface CollectionPublicationStore {
  list(ownerId: string): Promise<CollectionPublication[]>;
  publish(ownerId: string, request: PublishCollectionRequest): Promise<CollectionPublication>;
  unpublish(ownerId: string, collectionLocalId: string): Promise<boolean>;
}

/** Unauthenticated read path for public collection pages and RSS output. */
export interface PublicCollectionReader {
  getBySlug(slug: string): Promise<CollectionPublication | null>;
  /**
   * public (not unlisted) collections only, per the design: unlisted stays
   * reachable by direct link but never appears in a discovery listing.
   */
  listPublic(limit: number, offset: number): Promise<{ items: CollectionPublicationSummary[]; hasMore: boolean }>;
  /** Public collections holding at least one item from the named source, newest first. */
  listPublicBySource(sourceName: string, limit: number): Promise<CollectionPublicationSummary[]>;
}

/** A public, still-published collection row small enough for the sitemap. */
export interface SitemapPublicationEntry {
  slug: string;
  updatedAt: string;
  ownerHandle: string;
}

export interface CollectionFollowStore {
  /**
   * Subscribe to a live publication the actor can canSee. Throws
   * {@link CollectionNotFoundError} when the id is missing or unpublished, and
   * {@link CollectionForbiddenError} when the actor cannot read it (private, or
   * followers-tier without a profile follow). Public and unlisted succeed for
   * any signed-in actor.
   */
  follow(followerId: string, publicationId: string): Promise<void>;
  unfollow(followerId: string, publicationId: string): Promise<void>;
  /**
   * Live followed publications the actor can still canSee, most-recently-
   * followed first. After revocation (public → private/followers) a former
   * collection-follower does not receive items unless they still clear canSee
   * (owner, or profile-follower of a followers-tier collection). Unlisted
   * remains: it is reachable by link, not a listing rule.
   */
  listFollowed(followerId: string): Promise<CollectionPublication[]>;
  listFollowedSummaries?(followerId: string): Promise<CollectionPublicationSummary[]>;
}

function randomToken(): string {
  return globalThis.crypto?.randomUUID?.().replace(/-/g, "").slice(0, 8) ?? Math.random().toString(36).slice(2, 10);
}

function toPublication(data: Record<string, unknown>, items: Record<string, unknown>[]): CollectionPublication {
  return {
    id: String(data.id),
    archiveId: String(data.archive_id),
    ownerId: String(data.owner_id),
    collectionLocalId: String(data.collection_local_id),
    slug: String(data.slug),
    visibility: data.visibility as CollectionPublication["visibility"],
    name: String(data.name),
    description: String(data.description ?? ""),
    curatorNote: String(data.curator_note ?? ""),
    attribution: String(data.attribution ?? ""),
    publishedAt: String(data.published_at),
    updatedAt: String(data.updated_at),
    unpublishedAt: typeof data.unpublished_at === "string" ? data.unpublished_at : null,
    items: items
      .slice()
      .sort((a, b) => Number(a.position) - Number(b.position))
      .map((item) => ({
        itemLocalId: String(item.item_local_id),
        position: Number(item.position),
        title: String(item.title),
        url: String(item.url),
        sourceName: String(item.source_name ?? ""),
        author: String(item.author ?? ""),
        excerpt: String(item.excerpt ?? ""),
        curatorComment: String(item.curator_comment ?? ""),
      })),
  };
}

export class SupabaseCollectionPublicationStore
  implements CollectionPublicationStore, PublicCollectionReader, CollectionFollowStore
{
  // A TS parameter-property constructor here breaks any test file that imports this
  // module under node --experimental-strip-types (strip-only, no transform) — see
  // archiveSyncStore.server.ts, which avoids the same shorthand for that reason.
  private readonly supabase: SupabaseClient;

  constructor(supabase: SupabaseClient) {
    this.supabase = supabase;
  }

  /**
   * Read by stable slug. The admin client bypasses RLS, so this returns a row
   * at ANY visibility tier that is still live — the caller (the /c/[slug] page)
   * resolves a Viewer and applies canSee() for the private/followers tiers.
   * public/unlisted keep a zero-auth fast path there. Unpublished rows are
   * filtered here since there is no viewer for whom they are visible.
   */
  async getBySlug(slug: string): Promise<CollectionPublication | null> {
    const { data, error } = await this.supabase
      .from("collection_publications")
      .select("*")
      .eq("slug", slug)
      .is("unpublished_at", null)
      .maybeSingle();
    if (error) throw error;
    if (!data) return null;
    const items = await this.collectionItems([String((data as { id: string }).id)]);
    return toPublication(data as Record<string, unknown>, items);
  }

  async listPublic(limit: number, offset: number): Promise<{ items: CollectionPublicationSummary[]; hasMore: boolean }> {
    const boundedLimit = Math.min(Math.max(Math.trunc(limit), 1), MAX_DISCOVER_PAGE_SIZE);
    const boundedOffset = Math.max(Math.trunc(offset), 0);
    const { data, error } = await this.supabase
      .from("collection_publications")
      .select("id,slug,name,description,curator_note,attribution,published_at,updated_at,collection_publication_items(count)")
      .eq("visibility", "public")
      .is("unpublished_at", null)
      .order("published_at", { ascending: false })
      .order("id", { ascending: false })
      // one extra row beyond the page tells us whether there's a next page
      .range(boundedOffset, boundedOffset + boundedLimit);
    if (error) throw error;
    const rows = (data ?? []) as Record<string, unknown>[];
    const hasMore = rows.length > boundedLimit;
    const page = rows.slice(0, boundedLimit);
    return {
      items: page.map(toSummary),
      hasMore,
    };
  }

  async listPublicBySource(sourceName: string, limit: number): Promise<CollectionPublicationSummary[]> {
    const name = sourceName.trim();
    if (!name) return [];
    const boundedLimit = Math.min(Math.max(Math.trunc(limit), 1), MAX_DISCOVER_PAGE_SIZE);
    // Filter public + live publications that contain at least one item from
    // `sourceName` via inner join so unlisted rows never consume a pre-filter cap.
    const { data: matched, error: matchError } = await this.supabase
      .from("collection_publications")
      .select("id,collection_publication_items!inner(source_name)")
      .eq("visibility", "public")
      .is("unpublished_at", null)
      .eq("collection_publication_items.source_name", name)
      .order("published_at", { ascending: false })
      .limit(boundedLimit);
    if (matchError) throw matchError;
    const ids = [...new Set(((matched ?? []) as { id: string }[]).map((row) => String(row.id)))];
    if (!ids.length) return [];

    const { data, error } = await this.supabase
      .from("collection_publications")
      .select("id,slug,name,description,curator_note,attribution,published_at,updated_at,collection_publication_items(count)")
      .in("id", ids)
      .eq("visibility", "public")
      .is("unpublished_at", null)
      .order("published_at", { ascending: false })
      .limit(boundedLimit);
    if (error) throw error;
    return ((data ?? []) as Record<string, unknown>[]).map(toSummary);
  }

  /**
   * Public, still-published collections for the sitemap, newest update first.
   * Unlisted and private rows are excluded. The owner handle is resolved from
   * profiles (owner_id points at auth.users, not a profiles foreign key).
   * A missing profile yields an empty handle so the caller can still list the
   * collection without inventing a profile URL.
   */
  async listSitemapEntries(limit = 500): Promise<SitemapPublicationEntry[]> {
    const requested = Number.isFinite(limit) ? Math.trunc(limit) : 500;
    const boundedLimit = Math.min(Math.max(requested, 1), 500);
    const { data, error } = await this.supabase
      .from("collection_publications")
      .select("slug,updated_at,owner_id")
      .eq("visibility", "public")
      .is("unpublished_at", null)
      .order("updated_at", { ascending: false })
      .limit(boundedLimit);
    if (error) throw error;
    const rows = (data ?? []) as { slug: string; updated_at: string; owner_id: string }[];
    if (!rows.length) return [];

    const ownerIds = [...new Set(rows.map((row) => String(row.owner_id)))];
    const handleRows: { id: string; handle: string }[] = [];
    for (let start = 0; start < ownerIds.length; start += IN_CHUNK_SIZE) {
      const { data: profiles, error: profileError } = await this.supabase
        .from("profiles")
        .select("id,handle")
        .in("id", ownerIds.slice(start, start + IN_CHUNK_SIZE));
      if (profileError) throw profileError;
      handleRows.push(...((profiles ?? []) as { id: string; handle: string }[]));
    }
    const handles = new Map(
      handleRows.map((profile) => [String(profile.id), String(profile.handle)]),
    );

    return rows.map((row) => ({
      slug: String(row.slug),
      updatedAt: String(row.updated_at),
      ownerHandle: handles.get(String(row.owner_id)) ?? "",
    }));
  }

  async follow(followerId: string, publicationId: string): Promise<void> {
    const { data, error: lookupError } = await this.supabase
      .from("collection_publications")
      .select("id,visibility,owner_id,unpublished_at")
      .eq("id", publicationId)
      .maybeSingle();
    if (lookupError) throw lookupError;
    if (!data || (data as { unpublished_at: string | null }).unpublished_at !== null) {
      throw new CollectionNotFoundError("Collection not found");
    }
    const publication = data as { visibility: Visibility; owner_id: string };
    const followsOwner =
      followerId !== publication.owner_id && publication.visibility === "followers"
        ? await this.actorFollowsOwner(followerId, publication.owner_id)
        : false;
    if (!actorCanReachTarget(
      { visibility: publication.visibility, ownerId: publication.owner_id },
      followerId,
      followsOwner,
    )) {
      throw new CollectionForbiddenError("You cannot follow a collection you cannot see");
    }

    const { error } = await this.supabase
      .from("collection_follows")
      .upsert({ follower_id: followerId, publication_id: publicationId }, { onConflict: "publication_id,follower_id" });
    if (error) throw error;
  }

  async unfollow(followerId: string, publicationId: string): Promise<void> {
    const { error } = await this.supabase
      .from("collection_follows")
      .delete()
      .eq("follower_id", followerId)
      .eq("publication_id", publicationId);
    if (error) throw error;
  }

  private async loadFollowedRows(followerId: string, selectColumns: string) {
    const follows = await readAllPages(
      (from, to) => this.supabase
        .from("collection_follows")
        .select("publication_id, created_at")
        .eq("follower_id", followerId)
        .order("created_at", { ascending: false })
        .order("publication_id", { ascending: false })
        .range(from, to)
    );
    const publicationIds = [...new Set((follows as { publication_id: string }[]).map((entry) => String(entry.publication_id)))];
    if (!publicationIds.length) return { publicationIds: [] as string[], rows: [] as Record<string, unknown>[] };

    const rows: Record<string, unknown>[] = [];
    for (let start = 0; start < publicationIds.length; start += IN_CHUNK_SIZE) {
      const { data: publications, error: publicationsError } = await this.supabase
        .from("collection_publications")
        .select(selectColumns)
        .in("id", publicationIds.slice(start, start + IN_CHUNK_SIZE))
        .is("unpublished_at", null);
      if (publicationsError) throw publicationsError;
      rows.push(...((publications ?? []) as unknown as Record<string, unknown>[]));
    }
    if (!rows.length) return { publicationIds, rows: [] as Record<string, unknown>[] };

    const annotated = rows.map((entry) => ({
      entry,
      ownerId: String(entry.owner_id),
      visibility: entry.visibility as CollectionPublication["visibility"],
    }));
    const ownerIdsNeedingFollow = [...new Set(
      annotated
        .filter((row) => row.ownerId !== followerId && row.visibility === "followers")
        .map((row) => row.ownerId),
    )];
    const followedOwnerIds = await this.followedOwnerIds(followerId, ownerIdsNeedingFollow);
    const reachable = filterFollowedCollections(annotated, followerId, followedOwnerIds);
    return { publicationIds, rows: reachable.map((row) => row.entry) };
  }

  async listFollowed(followerId: string): Promise<CollectionPublication[]> {
    const { publicationIds, rows: reachable } = await this.loadFollowedRows(followerId, "*");
    if (!reachable.length) return [];

    const items = await this.collectionItems(reachable.map((row) => String(row.id)));
    const itemsByPublication = new Map<string, Record<string, unknown>[]>();
    for (const item of items) {
      const key = String(item.publication_id);
      const grouped = itemsByPublication.get(key) ?? [];
      grouped.push(item);
      itemsByPublication.set(key, grouped);
    }

    // Preserve most-recently-followed-first order rather than the publications query's own ordering.
    const byId = new Map(reachable.map((row) => [String(row.id), row]));
    return publicationIds
      .map((id) => byId.get(id))
      .filter((entry): entry is Record<string, unknown> => Boolean(entry))
      .map((entry) => toPublication(entry, itemsByPublication.get(String(entry.id)) ?? []));
  }

  async listFollowedSummaries(followerId: string): Promise<CollectionPublicationSummary[]> {
    const { publicationIds, rows: reachable } = await this.loadFollowedRows(
      followerId,
      "id,owner_id,visibility,slug,name,description,curator_note,attribution,published_at,updated_at,collection_publication_items(count)"
    );
    if (!reachable.length) return [];
    const byId = new Map(reachable.map((row) => [String(row.id), row]));
    return publicationIds
      .map((id) => byId.get(id))
      .filter((entry): entry is Record<string, unknown> => Boolean(entry))
      .map(toSummary);
  }

  async list(ownerId: string): Promise<CollectionPublication[]> {
    const archiveId = await this.archiveId(ownerId);
    if (!archiveId) return [];
    const { data: publications, error } = await this.supabase
      .from("collection_publications")
      .select("*")
      .eq("archive_id", archiveId)
      .order("published_at", { ascending: false });
    if (error) throw error;
    const rows = (publications ?? []) as Record<string, unknown>[];
    if (!rows.length) return [];
    const items = await this.collectionItems(rows.map((entry) => String(entry.id)));
    const itemsByPublication = new Map<string, Record<string, unknown>[]>();
    for (const item of items) {
      const key = String(item.publication_id);
      const grouped = itemsByPublication.get(key) ?? [];
      grouped.push(item);
      itemsByPublication.set(key, grouped);
    }
    return rows.map((entry) => toPublication(entry, itemsByPublication.get(String(entry.id)) ?? []));
  }

  async publish(ownerId: string, request: PublishCollectionRequest): Promise<CollectionPublication> {
    const { data: target, error: targetError } = await this.supabase
      .rpc("get_archive_collection", {
        p_owner_id: ownerId,
        p_collection_local_id: request.collectionLocalId,
      })
      .maybeSingle();
    if (targetError) throw targetError;
    if (!target) throw new CollectionNotFoundError("Collection not found");

    const row = target as { archive_id: string; collection: unknown; items: unknown };
    const parsedCollection = parseArchiveCollection(row.collection);
    if (!parsedCollection.ok) throw new Error(`Stored archive collection is corrupt: ${parsedCollection.error}`);
    const rawItems = Array.isArray(row.items) ? row.items : [];
    const parsedItems = rawItems.map((entry, idx) => {
      const parsed = parseArchiveItem(entry);
      if (!parsed.ok) throw new Error(`Stored archive item[${idx}] is corrupt: ${parsed.error}`);
      return parsed.value;
    });

    const archiveId = String(row.archive_id);
    const collection = parsedCollection.value;

    const base = proposeSlug(collection.name);
    let candidateSlug = base;
    for (let attempt = 0; attempt < MAX_SLUG_ATTEMPTS; attempt += 1) {
      const derived = derivePublicationSnapshot(collection, parsedItems, {
        visibility: request.visibility,
        slug: candidateSlug,
        curatorNote: request.curatorNote,
        attribution: request.attribution,
      });
      const validated = parsePublicationSnapshot(derived);
      if (!validated.ok) throw new Error(`Derived publication is invalid: ${validated.error}`);

      const { data, error } = await this.supabase
        .rpc("publish_collection", {
          p_owner_id: ownerId,
          p_archive_id: archiveId,
          p_collection_local_id: validated.value.collectionLocalId,
          p_slug: validated.value.slug,
          p_visibility: validated.value.visibility,
          p_name: validated.value.name,
          p_description: validated.value.description,
          p_curator_note: validated.value.curatorNote,
          p_attribution: validated.value.attribution,
          p_items: validated.value.items,
        })
        .single();

      if (error) {
        // A unique_violation here is almost always the slug; on a first publish, retry with a
        // disambiguated slug. (In the rare case of a concurrent double-publish race on the same
        // collection, this also retries harmlessly until MAX_SLUG_ATTEMPTS is exhausted.)
        if (error.code === UNIQUE_VIOLATION && attempt < MAX_SLUG_ATTEMPTS - 1) {
          candidateSlug = slugWithSuffix(base, randomToken());
          continue;
        }
        throw error;
      }
      const published = data as { publication_id: string };
      return this.publication(published.publication_id);
    }
    throw new SlugExhaustedError("Could not find an available slug for this collection");
  }

  async unpublish(ownerId: string, collectionLocalId: string): Promise<boolean> {
    const archiveId = await this.archiveId(ownerId);
    if (!archiveId) throw new CollectionNotFoundError("Collection not found");
    const { data, error } = await this.supabase.rpc("unpublish_collection", {
      p_owner_id: ownerId,
      p_archive_id: archiveId,
      p_collection_local_id: collectionLocalId,
    });
    if (error) throw error;
    return Boolean(data);
  }

  private async publication(publicationId: string): Promise<CollectionPublication> {
    const { data, error } = await this.supabase.from("collection_publications").select("*").eq("id", publicationId).single();
    if (error) throw error;
    const items = await this.collectionItems([publicationId]);
    return toPublication(data as Record<string, unknown>, items);
  }

  /** Page item rows and split large IN lists so neither PostgREST limit truncates an archive. */
  private async collectionItems(publicationIds: string[], columns = "*"): Promise<Record<string, unknown>[]> {
    const items: Record<string, unknown>[] = [];
    for (let start = 0; start < publicationIds.length; start += IN_CHUNK_SIZE) {
      const ids = publicationIds.slice(start, start + IN_CHUNK_SIZE);
      const page = await readAllPages((from, to) => this.supabase
        .from("collection_publication_items")
        .select(columns)
        .in("publication_id", ids)
        .order("publication_id")
        .order("position")
        .range(from, to));
      items.push(...(page as unknown as Record<string, unknown>[]));
    }
    return items;
  }

  private async actorFollowsOwner(followerId: string, ownerId: string): Promise<boolean> {
    const { count, error } = await this.supabase
      .from("profile_follows")
      .select("follower_id", { count: "exact", head: true })
      .eq("follower_id", followerId)
      .eq("followee_id", ownerId);
    if (error) throw error;
    return (count ?? 0) > 0;
  }

  /** Profile-follow edges from `followerId` onto the given owners. Empty `ownerIds` skips the query. */
  private async followedOwnerIds(followerId: string, ownerIds: string[]): Promise<Set<string>> {
    if (!ownerIds.length) return new Set();
    const followed = new Set<string>();
    for (let start = 0; start < ownerIds.length; start += IN_CHUNK_SIZE) {
      const { data, error } = await this.supabase
        .from("profile_follows")
        .select("followee_id")
        .eq("follower_id", followerId)
        .in("followee_id", ownerIds.slice(start, start + IN_CHUNK_SIZE));
      if (error) throw error;
      for (const row of (data ?? []) as { followee_id: string }[]) {
        followed.add(String(row.followee_id));
      }
    }
    return followed;
  }

  private async archiveId(ownerId: string): Promise<string | null> {
    const { data, error } = await this.supabase.from("archives").select("id").eq("owner_id", ownerId).maybeSingle();
    if (error) throw error;
    return data ? String((data as { id: string }).id) : null;
  }
}
