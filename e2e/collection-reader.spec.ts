import { expect, seedFirstRunSkipped, signIn, signOut, test } from "./support/fixtures";
import { seedCollection } from "./support/collections";
import { newEstablishedUser } from "./support/testUsers";

// Real authentication, publication storage and Reader requests: do not mock the
// followed endpoint. Requires the disposable Supabase stack used by CI.
test("two accounts publish, follow, save, update and revoke a Reader collection", async ({ establishedUser, browser, baseURL }) => {
  test.setTimeout(180_000);
  const { page: owner, handle } = establishedUser;
  const followerContext = await browser.newContext({ baseURL });
  const follower = await followerContext.newPage();
  await seedFirstRunSkipped(follower);
  const collection = await seedCollection(owner, handle);
  const { name } = collection;
  const first = `Reader entry ${handle}`;
  const second = `Reader entry ${handle}-next`;

  // Keep the Reader in its default source-column layout on every navigation.
  await follower.addInitScript(() => {
    const prefs = JSON.parse(localStorage.getItem("coeus.prefs.v1") ?? "{}");
    localStorage.setItem("coeus.prefs.v1", JSON.stringify({ sourceOrder: [], ...prefs, homeView: "grid" }));
  });

  function externalLink(title: string) {
    return follower.getByRole("link", { name: `${title} (opens in a new tab)`, exact: true });
  }

  async function readerHas(title: string, present: boolean) {
    const loaded = follower.waitForResponse((response) => response.url().includes("/api/collections/followed") && response.request().method() === "GET");
    await follower.goto("/");
    expect((await loaded).ok()).toBeTruthy();
    const story = externalLink(title);
    if (present) await expect(story).toBeVisible({ timeout: 20_000 });
    else {
      // Wait for the request result to be committed, not merely initial HTML.
      await expect.poll(async () => {
        const response = await follower.request.get("/api/collections/followed");
        expect(response.ok()).toBeTruthy();
        const data = await response.json() as { publications: { name: string }[] };
        return data.publications.some((entry) => entry.name === name);
      }).toBe(false);
      await expect.poll(() => follower.evaluate(() => {
        const prefs = JSON.parse(localStorage.getItem("coeus.prefs.v1") ?? "{}");
        return (prefs.sourceOrder ?? []).some((id: string) => id.startsWith("c:"));
      })).toBe(false);
      await expect(story).toHaveCount(0);
    }
  }

  const hero = follower.locator(".public-collection-hero");
  try {
    await signIn(follower, newEstablishedUser());
    const publication = await collection.publish("public");
    const collectionPath = `/c/${publication.slug}`;

    await follower.goto("/discover");
    await expect(follower.getByRole("link", { name, exact: true })).toBeVisible();
    await follower.goto(`/@${handle}`);
    await follower.getByRole("link", { name, exact: true }).click();
    await expect(follower).toHaveURL(new RegExp(`${collectionPath}$`));
    await hero.getByRole("button", { name: "Follow collection", exact: true }).click();
    await expect(hero.getByRole("button", { name: "Following collection ✓" })).toBeEnabled();
    await readerHas(first, true);
    const row = follower.locator("li").filter({ has: externalLink(first) });
    await row.getByRole("button", { name: "+ save", exact: true }).click();
    await expect(row.getByRole("button", { name: "saved", exact: true })).toBeDisabled();
    await follower.goto("/archive");
    await expect(externalLink(first)).toBeVisible();
    await expect.poll(async () => {
      const response = await follower.request.get("/api/archive");
      if (!response.ok()) return false;
      const data = await response.json() as { snapshot: { archive: { items: { title: string }[] } } };
      return data.snapshot.archive.items.some((item) => item.title === first);
    }, { timeout: 20_000 }).toBe(true);
    await follower.reload();
    await expect(externalLink(first)).toBeVisible();

    await collection.append(`${handle}-next`);
    await collection.publish("public");
    await readerHas(second, true);
    await collection.publish("private");
    // A client that still has this source must not receive its previously loaded entries.
    const sourceId = `c:${publication.slug}`;
    const feed = await follower.request.post("/api/feeds", {
      data: { ids: [sourceId], customSources: [{ id: sourceId, name }] },
    });
    expect(feed.ok(), await feed.text()).toBeTruthy();
    expect((await feed.json()).sources).toEqual([
      expect.objectContaining({ id: sourceId, articles: [] }),
    ]);
    await readerHas(first, false);
    await collection.publish("public");
    // Visibility changes preserve the subscription, while filtering access.
    await readerHas(second, true);
    const unpublished = await owner.request.post("/api/collections/unpublish", {
      data: { collectionLocalId: collection.collectionId },
    });
    expect(unpublished.status(), await unpublished.text()).toBe(204);
    await readerHas(first, false);

    const republished = await collection.publish("public");
    const republishedPath = `/c/${republished.slug}`;
    await follower.goto(republishedPath);
    // Unpublishing may delete the subscription; establish it again if needed.
    const follow = hero.getByRole("button", { name: "Follow collection", exact: true });
    await expect(hero.getByRole("button", { name: /^(Follow collection|Following collection ✓)$/ })).toBeEnabled();
    if (await follow.count()) await follow.click();
    await expect(hero.getByRole("button", { name: "Following collection ✓" })).toBeEnabled();
    await readerHas(second, true);
    await follower.goto(republishedPath);
    await hero.getByRole("button", { name: "Following collection ✓" }).click();
    await expect(hero.getByRole("button", { name: "Follow collection", exact: true })).toBeEnabled();
    await readerHas(second, false);
    // Removing a source must not delete the follower's independently saved copy.
    await follower.goto("/archive");
    await expect(externalLink(first)).toBeVisible();
  } finally {
    try {
      await signOut(follower);
    } finally {
      await followerContext.close();
    }
  }
});
