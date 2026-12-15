import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { signIn } from '../../e2e/support/fixtures.ts';
import { newEstablishedUser, newFreshUser } from '../../e2e/support/testUsers.ts';

export type FixtureIdentityKind = 'owner' | 'peer' | 'fresh' | 'empty';

/** Only reserved accounts; all persisted content belongs to these disposable identities. */
export class CrawlFixtures {
  private browser: Browser;
  private baseURL: string;
  private contexts: BrowserContext[] = [];
  private identities = new Map<string, Promise<{ context: BrowserContext; page: Page; handle?: string; id: string }>>();
  private publication?: Promise<{ slug: string; id: string; name: string; collectionLocalId: string }>;
  private reply?: Promise<string>;
  private pubSeq = 0;
  constructor(browser: Browser, baseURL: string) { this.browser=browser; this.baseURL=baseURL; }
  identity(kind: FixtureIdentityKind = 'owner') {
    if (!this.identities.has(kind)) this.identities.set(kind,(async () => {
      const context=await this.browser.newContext({ baseURL:this.baseURL }); this.contexts.push(context);
      const page=await context.newPage(); const user=kind==='fresh'?newFreshUser():newEstablishedUser();
      await signIn(page,user);
      const profile=await page.request.get('/api/account/profile');
      const body=await profile.json();
      // Fresh accounts intentionally have no profile; obtain user id from the established profile only.
      return { context,page,handle:user.profile?.handle,id:body.profile?.id ?? '' };
    })());
    return this.identities.get(kind)!;
  }
  async authenticate(page: Page, kind: FixtureIdentityKind = 'owner') {
    const identity=await this.identity(kind);
    await page.context().addCookies(await identity.context.cookies());
    return identity;
  }
  publishedCollection() {
    return this.publication ??= (async () => {
      const { page,handle }=await this.identity(); const suffix=`${handle!}-${++this.pubSeq}`;
      const initial=await page.request.get('/api/archive'); expect(initial.ok(),await initial.text()).toBeTruthy();
      const remote=await initial.json(); const now=new Date().toISOString();
      const collectionId=`verification-collection-${suffix}`; const itemId=`verification-item-${suffix}`; const name=`Verification collection ${suffix}`;
      const collection={ id:collectionId,name,description:'Browser verification fixture.',visibility:'public',kind:'personal',createdAt:now };
      const item={ id:itemId,articleId:`verification-${suffix}`,title:'Verification source article',url:`https://example.com/verification/${suffix}`,sourceName:'Example',topic:'Testing',summary:'Canonical verification source.',author:'E2E',publishedAt:now,savedAt:now,state:'kept',starred:false,collectionIds:[collectionId],tags:[],note:'' };
      const operations=[['collection',collection],['item',item]].map(([kind,value]) => ({ operationId:`verification-${kind}-${suffix}`,action:'upsert',entityKind:kind,entityId:(value as typeof item).id,changedFields:Object.keys(value),value }));
      const synced=await page.request.post('/api/archive/sync',{ data:{ syncVersion:1,archiveId:remote.archiveId,clientId:`verification-${suffix}`,baseRevision:remote.snapshot.revision,operations } });
      expect(synced.ok(),await synced.text()).toBeTruthy();
      const response=await page.request.post('/api/collections/publish',{ data:{ collectionLocalId:collectionId,visibility:'public',curatorNote:'Browser verification fixture.',attribution:'' } });
      expect(response.status(),await response.text()).toBe(201);
      const created = await response.json() as { slug:string;id:string;name:string };
      return { ...created, collectionLocalId: collectionId };
    })();
  }
  async ensureNoPublishedCollection() {
    if (!this.publication) return;
    const current = await this.publication;
    const { page } = await this.identity();
    const response = await page.request.post('/api/collections/unpublish', { data: { collectionLocalId: current.collectionLocalId } });
    expect([204, 404]).toContain(response.status());
    this.publication = undefined;
    this.reply = undefined;
  }
  async follow(direction: 'followers'|'following') {
    const owner=await this.identity(); const peer=await this.identity('peer');
    const actor=direction==='followers'?peer:owner; const target=direction==='followers'?owner:peer;
    const response=await actor.page.request.post('/api/profiles/follow',{ data:{ profileId:target.id } });
    expect(response.ok(),await response.text()).toBeTruthy();
    return peer.handle!;
  }
  thread() {
    return this.reply ??= (async () => {
      const publication=await this.publishedCollection(); const { page }=await this.identity();
      const response=await page.request.post('/api/replies',{ data:{ targetType:'collection',targetId:publication.id,body:'Verification thread root' } });
      expect(response.status(),await response.text()).toBe(201);
      return (await response.json()).replyId as string;
    })();
  }
  async populateThread() {
    const root=await this.thread(); const publication=await this.publishedCollection(); const { page }=await this.identity('peer');
    const response=await page.request.post('/api/replies',{ data:{ targetType:'collection',targetId:publication.id,parentId:root,body:'Verification thread reply' } });
    expect(response.status(),await response.text()).toBe(201);
  }
  async cleanup() {
    // Existing test endpoint clears all reserved identities. Serialize crawler and E2E invocations.
    const context=await this.browser.newContext({ baseURL:this.baseURL });
    try {
      const response=await context.request.delete('/api/test/session?purge=1');
      if (!response.ok()) throw Error(`Reserved test-account cleanup failed (${response.status()}): ${await response.text()}`);
    } finally { await context.close(); await Promise.all(this.contexts.map((c)=>c.close())); }
  }
}
