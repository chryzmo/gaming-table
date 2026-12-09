import { expect, test, type Page } from '@playwright/test';
import { e2eDM, goToTable, joinAs, signIn, uniqueName } from './fixtures.ts';

async function openDice(page: Page) {
  await page.getByRole('button', { name: /^Dice/ }).click();
  return page.getByRole('complementary', { name: 'Dice' });
}

async function roll(page: Page, expression: string, audience: string) {
  const tray = page.getByRole('complementary', { name: 'Dice' });
  await tray.getByLabel('Dice to roll').fill(expression);
  await tray.getByRole('radio', { name: audience }).check();
  await tray.getByRole('button', { name: 'Roll' }).click();
}

/** The rolls in a page's tray, newest first, as their accessible names. */
const history = (page: Page) =>
  page
    .getByRole('complementary', { name: 'Dice' })
    .getByRole('list', { name: 'Rolls' })
    .getByRole('listitem')
    .evaluateAll((items) => items.map((i) => i.getAttribute('aria-label') ?? ''));

test('dice: everyone sees public rolls, and only their audience sees the others', async ({
  page,
  browser,
}) => {
  await signIn(page, e2eDM);
  await page.goto('/');
  const campaignName = uniqueName('Dice campaign');
  await page.getByLabel('New campaign name').fill(campaignName);
  await page.getByRole('button', { name: 'Create campaign' }).click();
  await page
    .getByRole('list', { name: 'Campaigns' })
    .getByRole('link', { name: campaignName })
    .click();
  await page.getByRole('button', { name: 'Create invitation link' }).click();
  const link = await page.getByLabel('Share this link with your players').inputValue();
  await goToTable(page);
  await expect(page.getByRole('button', { name: /^Dice/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'Start session' }).click();

  const grog = await joinAs(browser, link, 'Grog');
  const pike = await joinAs(browser, link, 'Pike');
  try {
    const gp = grog.page;
    const pp = pike.page;
    const dmTray = await openDice(page);
    const grogTray = await openDice(gp);

    // A public roll, built with the quick buttons: everyone sees the same
    // result; Pike, with the tray closed, gets a notice.
    await grogTray.getByRole('button', { name: 'Add a d20' }).click();
    await grogTray.getByRole('button', { name: 'Add a d20' }).click();
    await grogTray.getByLabel('Dice to roll').press('End');
    await grogTray.getByLabel('Dice to roll').pressSequentially('kh1 + 3');
    await grogTray.getByRole('button', { name: 'Roll' }).click();
    const mine = grogTray.getByRole('listitem', { name: /^You rolled 2d20kh1 \+ 3: \d+$/ });
    await expect(mine).toHaveAttribute('data-mine', 'true');
    await expect(mine.locator('.roll-total svg')).toBeVisible();
    const total = (await mine.getAttribute('aria-label'))?.split(': ')[1] ?? '';
    const said = `Grog rolled 2d20kh1 + 3: ${total}`;
    await expect(dmTray.getByRole('listitem', { name: said })).toHaveAttribute(
      'data-mine',
      'false',
    );
    await expect(pp.getByText(said)).toBeVisible();
    await expect(pp.getByRole('button', { name: 'Dice (new rolls)' })).toBeVisible();
    // One of the two d20s is dropped.
    await expect(mine.locator('.die[data-dropped="true"]')).toHaveCount(1);
    await expect(mine.locator('.die')).toHaveCount(2);

    // Pike to the game master: Pike and the DM only.
    const pikeTray = await openDice(pp);
    await roll(pp, '1d6 + 1', 'Me and the game master');
    await expect(pikeTray.getByRole('listitem', { name: /^You rolled 1d6 \+ 1: / })).toBeVisible();
    await expect(dmTray.getByRole('listitem', { name: /^Pike rolled 1d6 \+ 1: / })).toBeVisible();

    // Grog to himself only: not even the DM.
    await roll(gp, '3d8kl1', 'Only me');
    await expect(grogTray.getByRole('listitem', { name: /^You rolled 3d8kl1: / })).toBeVisible();

    // The DM rolls for everyone; once it arrives, each history is complete.
    await roll(page, 'd100', 'Everyone');
    const dmRoll = /^Game master rolled 1d100: \d+$/;
    await expect(grogTray.getByRole('listitem', { name: dmRoll })).toBeVisible();
    await expect(pikeTray.getByRole('listitem', { name: dmRoll })).toBeVisible();
    await expect(dmTray.getByRole('listitem', { name: /^You rolled 1d100: / })).toHaveAttribute(
      'data-mine',
      'true',
    );

    const exprs = async (p: Page) =>
      (await history(p)).map((h) => h.replace(/: \d+$/, '').replace(/^.* rolled /, ''));
    expect(await exprs(page)).toEqual(['1d100', '1d6 + 1', '2d20kh1 + 3']);
    expect(await exprs(gp)).toEqual(['1d100', '3d8kl1', '2d20kh1 + 3']);
    expect(await exprs(pp)).toEqual(['1d100', '1d6 + 1', '2d20kh1 + 3']);
    // Not hidden in the page either.
    expect(await page.content()).not.toContain('3d8kl1');
    expect(await gp.content()).not.toContain('1d6 + 1');

    // An invalid expression is explained, and nothing is rolled.
    await roll(gp, '200d6', 'Everyone');
    await expect(grogTray.getByRole('alert')).toHaveText('Check the dice: at most 100 dice.');

    // A reload brings back what Grog may see.
    await gp.reload();
    await openDice(gp);
    await expect.poll(() => exprs(gp)).toEqual(['1d100', '3d8kl1', '2d20kh1 + 3']);
    await expect(mine).toHaveAttribute('data-mine', 'true');

    expect(grog.errors).toEqual([]);
    expect(pike.errors).toEqual([]);
  } finally {
    await grog.context.close();
    await pike.context.close();
  }
});
