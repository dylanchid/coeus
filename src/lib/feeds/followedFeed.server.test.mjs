import assert from "node:assert/strict";
import test from "node:test";
import { createClient } from "@supabase/supabase-js";
import { SupabaseFollowedFeedReader } from "./followedFeed.server.ts";

test("Following reads deep pages from listable collections in a stable order", async () => {
  const collections = Array.from({ length: 1_025 }, (_, index) => ({
    id: String(index).padStart(4, "0"),
    visibility: index < 20 ? "unlisted" : "followers",
    published_at: "2026-01-01T00:00:00Z",
  }));
  const client = createClient("https://example.invalid", "test-key", {
    auth: { persistSession: false },
    global: {
      fetch: async (input) => {
        const url = new URL(String(input));
        if (url.pathname.endsWith("/profile_follows")) {
          return Response.json([{ followee_id: "followed-profile" }]);
        }
        assert.ok(url.pathname.endsWith("/collection_publications"));
        assert.equal(url.searchParams.get("owner_id"), "in.(followed-profile)");
        assert.equal(url.searchParams.get("unpublished_at"), "is.null");
        assert.equal(url.searchParams.get("visibility"), "in.(followers,public)");
        assert.equal(url.searchParams.get("order"), "published_at.desc,id.asc");
        assert.equal(url.searchParams.get("limit"), "3");
        const offset = Number(url.searchParams.get("offset"));
        const rows = collections.filter(({ visibility }) => visibility === "followers");
        return Response.json(rows.slice(offset, offset + 3));
      },
    },
  });
  const reader = new SupabaseFollowedFeedReader(client);
  const page = await reader.listFollowedPeopleContent("viewer", 2, 1_001);
  assert.deepEqual(page.items.map((item) => item.publicationId), ["1021", "1022"]);
  assert.equal(page.hasMore, true);
  const lastPage = await reader.listFollowedPeopleContent("viewer", 2, 1_003);
  assert.deepEqual(lastPage.items.map((item) => item.publicationId), ["1023", "1024"]);
  assert.equal(lastPage.hasMore, false);
});
