import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { probeDocument } from './domProbes.ts';
test('probes report overflow, small targets and missing names while resolving label references', () => {
  const dom = new JSDOM('<button id="unnamed"></button><label for="query">Search</label><input id="query"><span id="name">Menu</span><button aria-labelledby="name"></button><button style="display:none"></button>', { runScripts: 'outside-only' });
  const { window } = dom;
  window.CSS = { escape: (value) => value };
  Object.defineProperty(window, 'innerWidth', { value: 375 });
  Object.defineProperty(window.document.documentElement, 'scrollWidth', { value: 400 });
  window.Element.prototype.getBoundingClientRect = () => ({ width: 30, height: 40 });
  try {
    const events = window.eval('('+probeDocument.toString()+')()');
    assert.equal(events.filter((e) => e.kind === 'layout_overflow').length, 1);
    assert.equal(events.filter((e) => e.kind === 'a11y_target_size').length, 3);
    const unnamed = events.filter((e) => e.kind === 'a11y_unnamed_control');
    assert.equal(unnamed.length, 1);
    assert.equal(unnamed[0].selector, '#unnamed');
  } finally { window.close(); }
});
test('44px named controls pass geometry and naming probes', () => {
  const dom = new JSDOM('<button aria-label="Save"></button>', { runScripts: 'outside-only' });
  dom.window.Element.prototype.getBoundingClientRect = () => ({ width: 44, height: 44 });
  try { assert.equal(dom.window.eval('('+probeDocument.toString()+')()').length, 0); }
  finally { dom.window.close(); }
});
test('desktop uses 24px minimum target size while mobile enforces 44px', () => {
  const dom = new JSDOM('<button aria-label="Save"></button>', { runScripts: 'outside-only' });
  Object.defineProperty(dom.window, 'innerWidth', { value: 1280 });
  dom.window.Element.prototype.getBoundingClientRect = () => ({ width: 30, height: 40 });
  try { assert.equal(dom.window.eval('('+probeDocument.toString()+')()').length, 0); }
  finally { dom.window.close(); }
});
