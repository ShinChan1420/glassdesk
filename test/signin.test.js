// Browser sign-ins can be cancelled, and starting again replaces one still waiting (the window's Cancel / Try again).
const test = require('node:test');
const assert = require('assert');
const OAuth = require('../src/main/util/OAuth');

const begin = (name) => {
  let page;
  const signedIn = OAuth.signIn({ name, open: (url) => { page = url; }, authorizationUrl: (redirect, state) => `${redirect}/?state=${state}&code=abc` });
  return { signedIn, page: async () => { while (!page) await new Promise((resolve) => setTimeout(resolve, 5)); return page; } };
};

test('Cancel stops a sign-in waiting for the browser', async () => {
  const { signedIn, page } = begin('Google');
  await page();
  OAuth.cancelAll();
  await assert.rejects(signedIn, (error) => error.message === 'Sign-in cancelled' && error.code === 'CANCELLED');
});

test('Try again replaces the waiting sign-in, and the new one still finishes', async () => {
  const first = begin('Microsoft');
  const firstPage = new URL(await first.page());
  const second = begin('Microsoft');
  await assert.rejects(first.signedIn, /Sign-in cancelled/);
  await assert.rejects(fetch(`http://127.0.0.1:${firstPage.port}/${firstPage.search}`)); // the old wait let go of its port
  const page = new URL(await second.page());
  const response = await fetch(`http://127.0.0.1:${page.port}/${page.search}`);
  assert.match(await response.text(), /Signed in/);
  const { code } = await second.signedIn;
  assert.strictEqual(code, 'abc');
});
