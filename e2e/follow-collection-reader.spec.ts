import type { Page } from "@playwright/test";
import { expect, seedFirstRunSkipped, signIn, signOut, test } from "./support/fixtures";
import { seedCollection } from "./support/collections";
import { newEstablishedUser } from "./support/testUsers";

function collectionSourceId(slug: string): string {
  return `c:${slug}`;
}

async function waitForCollectionInPrefs(page: Page, sourceId: string): Promise<void> {
  await expect.poll(async () => page.evaluate((id) => {
    const raw = localStorage.getItem("coeus.prefs.v1");
    if (!raw) return false;
    const prefs = JSON.parse(raw) as { sourceOrder?: string[] };
    return prefs.sourceOrder?.includes(id) ?? false;
  }, sourceId)).toBe(true);
}

test("follow collection wires a Reader column without disturbing profile follows", async ({ browser, establishedUser }) => {
  test.setTimeout(120_000);
  const { page: ownerPage, handle } = establishedUser;
  const suffix = Math.random().toString(36).slice(2, 8);
  const collection = await seedCollection(ownerPage, suffix);
  const publication = await collection.publish("public");
  const sourceId = collectionSourceId(publication.slug);

  const guestContext = await browser.newContext();
  const guestPage = await guestContext.newPage();
  await seedFirstRunSkipped(guestPage);
  await guestPage.route("**/*", (route) => {
    const url = route.request().url();
    if (url.includes("example.com")) return route.fulfill({ status: 200, body: "<html></html>", contentType: "text/html" });
    return route.continue();
  });

  try {
    await guestPage.goto(`/c/${publication.slug}`);
    await expect(guestPage.getByRole("heading", { name: publication.name })).toBeVisible();
    await guestPage.getByRole("link", { name: "Add RSS to your Reader" }).click();
    await expect(guestPage.getByPlaceholder("https://example.substack.com")).toHaveValue(`/c/${publication.slug}/rss.xml`);
    await guestPage.goBack();
    const follow = guestPage.locator(".public-collection-hero").getByRole("button", { name: "Follow collection" });
    await expect(follow).toBeEnabled();
    await follow.click();
    await expect(guestPage.locator(".public-collection-hero").getByRole("button", { name: "Following collection ✓" })).toBeVisible();
    await waitForCollectionInPrefs(guestPage, sourceId);

    await guestPage.goto("/");
    const column = guestPage.locator(`.source-col[data-source="${sourceId}"]`);
    await expect(column).toBeVisible({ timeout: 30_000 });
    await expect(column.locator(".source-collection-kicker")).toHaveText("[COLLECTION]");
    await expect(column.getByRole("link", { name: new RegExp(publication.name) })).toHaveAttribute("href", `/c/${publication.slug}`);
    await expect(column.getByRole("link", { name: `Reader entry ${suffix}` })).toBeVisible();

    await guestPage.goto(`/c/${publication.slug}`);
    await guestPage.locator(".public-collection-hero").getByRole("button", { name: "Following collection ✓" }).click();
    await guestPage.goto("/");
    await expect(guestPage.locator(`.source-col[data-source="${sourceId}"]`)).toHaveCount(0);
  } finally {
    await guestContext.close();
  }

  const followerContext = await browser.newContext();
  const followerPage = await followerContext.newPage();
  await seedFirstRunSkipped(followerPage);
  await followerPage.route("**/*", (route) => {
    const url = route.request().url();
    if (url.includes("example.com")) return route.fulfill({ status: 200, body: "<html></html>", contentType: "text/html" });
    return route.continue();
  });
  try {
    await signIn(followerPage, newEstablishedUser());
    await followerPage.goto(`/c/${publication.slug}`);
    const follow = followerPage.locator(".public-collection-hero").getByRole("button", { name: "Follow collection" });
    await follow.click();
    await expect(followerPage.locator(".public-collection-hero").getByRole("button", { name: "Following collection ✓" })).toBeVisible();
    await waitForCollectionInPrefs(followerPage, sourceId);

    const followed = await followerPage.request.get("/api/collections/followed");
    expect(followed.ok(), await followed.text()).toBeTruthy();
    expect((await followed.json()).publications).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: publication.id, slug: publication.slug }),
    ]));

    await followerPage.goto("/");
    await expect(followerPage.locator(`.source-col[data-source="${sourceId}"]`)).toBeVisible({ timeout: 30_000 });
    const prefsBeforeProfileFollow = await followerPage.evaluate(() => localStorage.getItem("coeus.prefs.v1"));
    const orderBefore = JSON.parse(prefsBeforeProfileFollow ?? "{}").sourceOrder as string[];
    await followerPage.goto(`/@${handle}`);
    const profileFollow = followerPage.getByRole("link", { name: `Follow @${handle}` });
    if (await profileFollow.count()) {
      await profileFollow.click();
    } else {
      await followerPage.getByRole("button", { name: `Follow @${handle}` }).click();
    }
    await followerPage.goto("/");
    const prefsAfterProfileFollow = await followerPage.evaluate(() => localStorage.getItem("coeus.prefs.v1"));
    const orderAfter = JSON.parse(prefsAfterProfileFollow ?? "{}").sourceOrder as string[];
    expect(orderAfter).toEqual(orderBefore);
    await expect(followerPage.locator(`.source-col[data-source="${sourceId}"]`)).toBeVisible({ timeout: 30_000 });
  } finally {
    await signOut(followerPage);
    await followerContext.close();
  }
});