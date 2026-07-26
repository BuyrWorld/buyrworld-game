import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';

/**
 * CONTRACT-TO-CASH VERTICAL SLICE
 * -----------------------------------------------------------------------------
 * Verifies the authored flagship order end-to-end through the real functions:
 * it's offered after the tutorial, the guided flow reaches the P&L review, and
 * every outcome (best / late / defective / loss-making) settles correctly through
 * the wallet — with a safe-recovery floor so a poor decision never wipes the save.
 */

const SAVE_KEY = 'buyrworld_game_save_v1';
async function cleanLoad(page: Page) {
  await page.addInitScript((k) => { try { localStorage.removeItem(k); } catch (e) {} }, SAVE_KEY);
  let lastErr: unknown;
  for (let attempt = 0; attempt < 4; attempt++) {
    try { await page.goto('/?pres=off', { waitUntil: 'commit', timeout: 30_000 }); await expect(page.locator('#title')).toBeVisible({ timeout: 30_000 }); return; }
    catch (e) { lastErr = e; }
  }
  throw lastErr;
}
async function startAndFinishTutorial(page: Page) {
  await cleanLoad(page);
  await page.locator('#btn-quick').click();
  await expect(page.locator('#title')).toBeHidden({ timeout: 10000 });
  await expect(page.locator('#hud-coins')).toBeVisible({ timeout: 10000 });
  const hint = page.locator('#play-hint-overlay');
  if (await hint.count()) { const b = hint.locator('button'); if (await b.count()) await b.first().click().catch(()=>{}); }
  await gate(page, 'runChain');                              // complete the tutorial
  await page.evaluate(() => document.querySelectorAll('#tut-summary,#next-step-modal,#unlock-card').forEach(e => e.remove()));
}
const gate = (page: Page, method: string, ...args: any[]) =>
  page.evaluate(([m, a]) => (window as any).__gate[m as string](...(a as any[])), [method, args] as const);

/**
 * Advance the frozen clock AND pump the sim loop.
 *
 * c2cAdvanceClock only moves game time; the waiting stages flow on the sim tick. Advancing
 * without ticking leaves the pipeline parked, which is why the goods-in and dispatch buttons
 * never appeared however long the click waited.
 */
async function warp(page: Page, mins: number, ticks = 8) {
  await gate(page, 'c2cAdvanceClock', mins);
  for (let i = 0; i < ticks; i++) await gate(page, 'c2cTick');
}
/** Step time forward until a decision button exists, then click it. */
async function clickWhenReady(page: Page, action: string, maxMins = 90) {
  for (let spent = 0; spent <= maxMins; spent++) {
    if (await gate(page, 'c2cHasButton', action)) break;
    await warp(page, 1);
  }
  await page.locator('#flagship-modal').locator(`[data-c2c="${action}"]`).click({ timeout: 10000 });
}

test.describe('Contract-to-Cash vertical slice', () => {
  test('the live pipeline modal drives the engine through every stage to the P&L review', async ({ page }) => {
    await startAndFinishTutorial(page);
    expect(await gate(page, 'flagAvailable')).toBe(true);   // authored order available post-tutorial
    await gate(page, 'flagGiveCoins', 2000);                // enough to source
    await gate(page, 'c2cFreezeClock', true);               // deterministic game-time for the test

    await page.evaluate(() => (window as any).openFlagshipOrder());
    const modal = page.locator('#flagship-modal');
    await expect(modal).toBeVisible();

    // customer_request → quotation_review → supplier_selection
    await modal.locator('[data-c2c="accept_request"]').click();
    await modal.locator('[data-c2c="accept_quote"]').click();
    await modal.locator('[data-c2coffer="standard"]').click();
    // The requirement is that the planned margin is visible BEFORE committing the PO. The
    // UI labels that row "Margin (estimate)"; "Planned margin" is a string it has never
    // rendered, so the old assertion tested a label rather than the requirement.
    await expect(modal).toContainText(/Margin/i);
    await expect(modal).toContainText(/estimate/i);
    await expect(modal).toContainText(/Committed cash/i);   // the other half of the decision
    await modal.locator('[data-c2c="commit_po"]').click();  // select_supplier + raise_po

    // supplier_in_progress → … → materials (advance the clock; the sim loop ticks it through)
    await gate(page, 'c2cForceRolls', { supplierOnTime: true });
    await clickWhenReady(page, 'resolve:hold');             // goods-in QC
    await clickWhenReady(page, 'run_production');           // production
    await clickWhenReady(page, 'dispatch');                 // final QC → dispatch
    await clickWhenReady(page, 'send_invoice');             // delivered → invoice
    await warp(page, 4);                                    // payment settles

    // the review itemises the full planned-vs-actual P&L
    await expect(modal).toContainText(/Order Review/i, { timeout: 10000 });
    await expect(modal).toContainText(/Revenue/i);
    await expect(modal).toContainText(/Material/i);
    await expect(modal).toContainText(/Inbound logistics/i);
    await expect(modal).toContainText(/Outbound logistics/i);
    await expect(modal).toContainText(/Gross profit/i);
    await expect(modal).toContainText(/satisfaction/i);
    expect((await gate(page, 'flagStep')).step).toBe('closed');
    // a performance record was written for the history view
    expect((await gate(page, 'c2cHistory')).length).toBe(1);

    await modal.locator('[data-c2c="done"]').click();
    expect((await gate(page, 'flagState')).done).toBe(true);

    // the performance-history view surfaces the closed order + supplier record
    const client = (await gate(page, 'c2cHistory'))[0].client;   // varied per order
    await page.evaluate(() => (window as any).openC2CHistory());
    const hist = page.locator('#c2c-history-modal');
    await expect(hist).toBeVisible();
    await expect(hist).toContainText(client);
    await expect(hist).toContainText(/Supplier performance/i);
    await expect(hist).toContainText(/Margin/i);
    await hist.locator('#c2c-hist-ok').click();

    // REPEATABLE: the order is available again and opening it starts a fresh one,
    // while the completed order stays in the history.
    expect(await gate(page, 'flagAvailable')).toBe(true);
    await page.evaluate(() => (window as any).openFlagshipOrder());
    expect((await gate(page, 'flagStep')).step).toBe('customer_request');
    expect((await gate(page, 'c2cHistory')).length).toBe(1);
  });

  test('a standard board contract can be fulfilled through the pipeline (engine generalisation)', async ({ page }) => {
    await startAndFinishTutorial(page);
    await gate(page, 'flagGiveCoins', 3000);
    await gate(page, 'c2cFreezeClock', true);
    const now = () => gate(page, 'c2cGameNow');

    // pick a sourceable board contract (post-tutorial the board is bracket/iron_bar)
    const list = await gate(page, 'c2cBoardList');
    const idx = list.findIndex((c: any) => c.canPipe);
    expect(idx).toBeGreaterThanOrEqual(0);
    const before = await gate(page, 'c2cContractCount');

    const started = await gate(page, 'c2cStartBoard', idx);
    expect(started.ok).toBe(true);
    expect(started.boardId).toBe(started.contractId);   // linked to the board contract
    const contractId = started.contractId;

    // drive the engine to close through the real adapter
    await gate(page, 'c2cAction', { type: 'accept_request' });
    await gate(page, 'c2cAction', { type: 'accept_quote' });
    await gate(page, 'c2cAction', { type: 'select_supplier', offerId: 'standard', qty: 16, deliveryId: 'van' });
    await gate(page, 'c2cAction', { type: 'raise_po', now: await now() });
    await gate(page, 'c2cForceRolls', { supplierOnTime: true });
    await gate(page, 'c2cAdvanceClock', 12);
    for (let i = 0; i < 6; i++) await gate(page, 'c2cTick');
    await gate(page, 'c2cAction', { type: 'resolve_materials', quarantine: 'hold' });
    await gate(page, 'c2cAction', { type: 'run_production' });
    for (let i = 0; i < 3; i++) await gate(page, 'c2cTick');
    await gate(page, 'c2cAction', { type: 'dispatch', rework: false, now: await now() });
    await gate(page, 'c2cAdvanceClock', 6);
    for (let i = 0; i < 3; i++) await gate(page, 'c2cTick');
    await gate(page, 'c2cAction', { type: 'send_invoice', now: await now() });
    await gate(page, 'c2cAdvanceClock', 2);
    for (let i = 0; i < 3; i++) await gate(page, 'c2cTick');

    // the board contract is completed + removed, counted, and recorded in history
    expect((await gate(page, 'c2cState')).stage).toBe('closed');
    const after = await gate(page, 'c2cContractCount');
    expect(after.delivered).toBe(before.delivered + 1);
    const stillListed = (await gate(page, 'c2cBoardList')).some((c: any) => c.id === contractId);
    expect(stillListed).toBe(false);
    expect((await gate(page, 'c2cHistory')).length).toBe(1);
  });

  test('the pipeline modal focuses its primary action for controller / keyboard', async ({ page }) => {
    await startAndFinishTutorial(page);
    await gate(page, 'uiSetMethod', 'gamepad');                 // non-pointer input
    await page.evaluate(() => (window as any).openFlagshipOrder());
    await expect(page.locator('#flagship-modal')).toBeVisible();
    // the customer_request card's primary (Review quotation) is focused with a ring
    let f = await gate(page, 'c2cFocus');
    expect(f.action).toBe('accept_request');
    expect(f.hasRing).toBe(true);
    // advancing a stage (non-pointer activation) moves focus to the new primary
    await page.evaluate(() => (document.querySelector('[data-c2c="accept_request"]') as HTMLElement).click());
    f = await gate(page, 'c2cFocus');
    expect(f.action).toBe('accept_quote');
  });

  test('best / late / defective / loss outcomes settle through the wallet, safely', async ({ page }) => {
    await startAndFinishTutorial(page);
    await gate(page, 'flagGiveCoins', 5000);                // headroom so every outcome is affordable

    const best   = await gate(page, 'flagSim', 'standard', 'van', 'best');
    const late   = await gate(page, 'flagSim', 'budget',   'van', 'late');
    const defect = await gate(page, 'flagSim', 'standard', 'van', 'defect');
    const loss   = await gate(page, 'flagSim', 'premium',  'courier', 'loss');

    // BEST — full revenue, real profit, top satisfaction; coins moved by the profit
    expect(best.grade).toBe('excellent');
    expect(best.actualRevenue).toBe(best.quotedRevenue);
    expect(best.profit).toBeGreaterThan(0);
    expect(best.coinDelta).toBe(best.profit);

    // LATE — a penalty cut the revenue below quote, but still profitable here
    expect(late.onTime).toBe(false);
    expect(late.actualRevenue).toBeLessThan(late.quotedRevenue);

    // DEFECTIVE — quality reduced value; a loss framed as a lesson
    expect(defect.actualRevenue).toBeLessThan(defect.quotedRevenue);
    expect(defect.satisfaction).toBeLessThan(100);

    // LOSS — genuine loss, but goodwill floor keeps revenue > 0 (safe recovery, req 8)
    expect(loss.profit).toBeLessThan(0);
    expect(loss.learning).toBe(true);
    expect(loss.actualRevenue).toBeGreaterThan(0);
    expect(loss.coinDelta).toBe(loss.profit);              // wallet moved exactly by the (negative) profit

    // and the wallet never went negative through any of it
    const finalCoins = (await gate(page, 'flagState')).coins;
    expect(finalCoins).toBeGreaterThanOrEqual(0);
  });
});
