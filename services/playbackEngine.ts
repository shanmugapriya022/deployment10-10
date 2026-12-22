/**
 * Replays recorded web flows in a real browser and streams the results.
 * The AutomatiQA server and the playback agent on a tester's computer both use
 * this module, so a flow behaves the same in both places.
 */
import type { Express } from 'express';
import type { Browser, BrowserContext, ElementHandle, Frame, Locator, Page, Response as PlaywrightResponse } from 'playwright';
import { findOtpSteps, httpErrorMessage, isRenderedDespite404, isLoginUrl, isSameSiteLogin, loginRequiredMessage } from '../utils/playbackRules';
import { getFallbackScreenshotSvg, isMobileAppTarget, sanitizeUrl, unwrapProxyUrl, urlsMatchOriginAndPath } from '../utils/playbackUrls';
import { StructuredLocator, toPlaywrightScript, isStableId } from './structuredLocator';
import { createSharedBrowserPool } from './sharedPlaybackBrowser';

export interface PlaybackSummary {
  slackConfig?: any;
  projectName?: string;
  url: string;
  totalSteps: number;
  passedCount: number;
  skippedCount: number;
  failedStep: number | null;
  error: string | null;
}

export interface PlaybackEngineOptions {
  launchBrowser: (options: { headless: boolean }) => Promise<Browser>;
  /** The tester can see the browser window and type an OTP into it. */
  hasScreen: boolean;
  /** Desktop Chrome keeps its own browser name and version. */
  keepBrowserIdentity?: boolean;
  onFinished?: (summary: PlaybackSummary) => void;
  /**
   * Keep one headless browser running between playbacks (the AutomatiQA server).
   * Each playback gets its own context in it. Off for the playback agent.
   */
  reuseHeadlessBrowser?: boolean;
}

interface PersistentPlaybackSession {
  browser: Browser;
  context: BrowserContext;
  page: Page;
  pageMap: Map<string, Page>;
  /** False when the browser is the shared one: close only the context. */
  ownsBrowser: boolean;
  idleTimer?: ReturnType<typeof setTimeout>;
}

/** The checkbox or radio a click step is meant to tick, with its state before the click. */
export interface ToggleControl {
  control: ElementHandle<HTMLInputElement>;
  type: 'checkbox' | 'radio';
  wasChecked: boolean;
  isLabel: boolean;
  /** A point inside the label that is not on a link, relative to the label. */
  safePoint: { x: number; y: number } | null;
}

/** A radio click always ends checked; a checkbox click flips it. */
export const desiredToggleState = (type: 'checkbox' | 'radio', wasChecked: boolean): boolean =>
  type === 'radio' ? true : !wasChecked;

/**
 * Returns the checkbox/radio behind a click target: the input itself, or the
 * input a label belongs to. Returns null for anything else, and for a link
 * inside a label (that click is meant to open the link).
 */
export async function findToggleControl(locator: Locator): Promise<ToggleControl | null> {
  // Clicks use strict: false, which acts on the first match; do the same here.
  const target = locator.first();
  try {
    // No named helper functions inside page code: some builds wrap them in a
    // helper that does not exist in the browser.
    const handle = await target.evaluateHandle((el: Element) => {
      const self = el as HTMLInputElement;
      if (self.tagName === 'INPUT' && (self.type === 'checkbox' || self.type === 'radio')) return el;
      if (el.closest('a, button')) return null;
      const label = (el.tagName === 'LABEL' ? el : el.closest('label')) as HTMLLabelElement | null;
      const control = label ? label.control as HTMLInputElement | null : null;
      if (control && control.tagName === 'INPUT' && (control.type === 'checkbox' || control.type === 'radio')) return control;
      return null;
    });
    const control = handle.asElement() as ElementHandle<HTMLInputElement> | null;
    if (!control) { await handle.dispose(); return null; }
    const details: Omit<ToggleControl, 'control'> = await target.evaluate((el: Element, input: any) => {
      const isLabel = el !== input;
      let safePoint: { x: number; y: number } | null = null;
      if (isLabel) {
        // Prefer the left edge (where custom boxes draw their circle), then the
        // vertical middle; skip any point that lands on a link or button.
        const box = el.getBoundingClientRect();
        const candidates = [
          { x: Math.min(10, box.width / 2), y: box.height / 2 },
          { x: Math.min(10, box.width / 2), y: Math.min(10, box.height / 2) },
          { x: box.width / 2, y: box.height / 2 }
        ];
        for (const point of candidates) {
          const hit = document.elementFromPoint(box.left + point.x, box.top + point.y);
          if (hit && el.contains(hit) && !hit.closest('a, button')) { safePoint = { x: Math.round(point.x), y: Math.round(point.y) }; break; }
        }
      }
      return { type: input.type as 'checkbox' | 'radio', wasChecked: input.checked, isLabel, safePoint };
    }, control as any);
    return { control, ...details };
  } catch {
    return null;
  }
}

/**
 * Makes sure the box ended in the state the click was meant to give it: tries
 * the input itself, then sets it with the events a real click fires. Returns a
 * warning when the box still is not right.
 */
export async function ensureToggleState(toggle: ToggleControl, stepDesc: string): Promise<string | null> {
  const want = desiredToggleState(toggle.type, toggle.wasChecked);
  const isRight = async () => (await toggle.control.evaluate((input: HTMLInputElement) => input.checked).catch(() => !want)) === want;
  try {
    await new Promise(resolve => setTimeout(resolve, 100));
    if (await isRight()) return null;
    await toggle.control.click({ force: true, timeout: 2000 }).catch(() => {});
    if (await isRight()) return null;
    await toggle.control.evaluate((input: HTMLInputElement, checked: boolean) => {
      input.checked = checked;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }, want).catch(() => {});
    if (await isRight()) return null;
    return `The ${toggle.type} for "${stepDesc}" did not become ${want ? 'checked' : 'unchecked'}.`;
  } finally {
    await toggle.control.dispose().catch(() => {});
  }
}

/**
 * Waits until the page stops changing: no DOM change for `quietMs`, at most
 * `maxMs`. Returns at once on a page that is already still, so it costs
 * almost nothing between ordinary steps. A navigation ends it early.
 */
export async function waitForDomQuiet(page: Page, quietMs = 120, maxMs = 800): Promise<void> {
  if (!page || page.isClosed()) return;
  // Sent as text so build tools cannot rewrite the code that runs in the page.
  await page.evaluate(`new Promise(function (resolve) {
    var quietTimer = null, maxTimer = null, observer = null;
    function finish() {
      clearTimeout(quietTimer); clearTimeout(maxTimer);
      if (observer) observer.disconnect();
      resolve(true);
    }
    if (!document.documentElement) { finish(); return; }
    observer = new MutationObserver(function () {
      clearTimeout(quietTimer);
      quietTimer = setTimeout(finish, ${Math.max(0, Math.round(quietMs))});
    });
    observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true, characterData: true });
    quietTimer = setTimeout(finish, ${Math.max(0, Math.round(quietMs))});
    maxTimer = setTimeout(finish, ${Math.max(0, Math.round(maxMs))});
  })`).catch(() => {});
}

export type NavigationTracker = { state: { request: any | null; navigated: boolean }; stop: () => void };

/** Notes whether an action starts loading a new page in the main frame. */
export function trackMainFrameNavigation(page: Page): NavigationTracker {
  const state = { request: null as any | null, navigated: false };
  const onRequest = (request: any) => {
    try { if (request.isNavigationRequest() && request.frame() === page.mainFrame()) state.request = request; } catch {}
  };
  const onNavigated = (frame: any) => { if (frame === page.mainFrame()) state.navigated = true; };
  page.on('request', onRequest);
  page.on('framenavigated', onNavigated);
  let stopped = false;
  return {
    state,
    stop: () => {
      if (stopped) return;
      stopped = true;
      page.off('request', onRequest);
      page.off('framenavigated', onNavigated);
    }
  };
}

/**
 * After a click/submit/key press: waits only as long as the page needs. Most
 * clicks open nothing new, so this ends once the page is still (usually well
 * under a second). When the action loads a new page, it waits for that page
 * to arrive and become ready.
 */
export async function settleAfterInteraction(page: Page, tracker: NavigationTracker, urlBefore: string): Promise<void> {
  try {
    if (!page || page.isClosed()) return;
    await waitForDomQuiet(page, 120, 800);
    if (page.isClosed()) return;
    const request = tracker.state.request;
    if (request && !tracker.state.navigated) {
      // A new page was requested but has not arrived yet.
      await Promise.race([
        page.waitForEvent('framenavigated', { predicate: frame => frame === page.mainFrame(), timeout: 15000 }),
        page.waitForEvent('requestfailed', { predicate: failed => failed === request, timeout: 15000 }),
        request.response().then((response: any) => (response && [204, 205].includes(response.status()) ? null : new Promise(() => {}))),
      ]).catch(() => {});
    }
    if (request) {
      await ensurePageFullyReady(page, 10000, { afterNavigation: true });
    } else if (tracker.state.navigated || page.url() !== urlBefore) {
      // In-page route change (single-page app): let the new view render.
      await ensurePageFullyReady(page, 4000);
      await waitForDomQuiet(page, 150, 1500);
    }
  } finally {
    tracker.stop();
  }
}

// Makes sure the page is loaded before a step. Between ordinary steps this
// returns almost at once; the network-quiet wait and render settle run only
// right after a new page was loaded. Each step still waits for its own element.
async function ensurePageFullyReady(page: Page, timeoutMs = 8000, options: { afterNavigation?: boolean } = {}) {
  try {
    if (page.isClosed()) return;
    // 1. Wait for standard DOM and full window load states
    await page.waitForLoadState('domcontentloaded', { timeout: Math.min(timeoutMs, 6000) }).catch(() => {});

    // 2. Fast check for readyState
    const isComplete = await page.evaluate(() => document.readyState === 'complete').catch(() => false);
    if (!isComplete) {
      await page.waitForLoadState('load', { timeout: Math.min(timeoutMs, 4000) }).catch(() => {});
    }

    if (options.afterNavigation) {
      // 3. Short settle for network requests (capped: pages that keep polling never go idle)
      await page.waitForLoadState('networkidle', { timeout: 1500 }).catch(() => {});
      // 4. Let the framework finish its first render (ends as soon as the page is still)
      await waitForDomQuiet(page, 150, 1000);
    }
  } catch (e) {
    // Non-blocking fallback
  }
}

// Helper for resilient element finding and interaction during playback
async function findAndInteractElement(page: Page, step: any, action: string, valueToFill?: string): Promise<{ success: boolean; error?: string; warning?: string; coordinates?: { x: number; y: number } | null; targetBox?: { x: number; y: number; width: number; height: number } | null }> {
  // Assert target page is open and valid
  if (!page || page.isClosed()) {
    return { success: false, error: 'Target page is closed or invalid.' };
  }

  const stepWarnings: string[] = [];

  // 0a. Check expectedOrigin and expectedUrl scope safety
  const stepExpectedUrl = step.expectedUrl || step.url || step.pageUrl;
  let stepExpectedOrigin = step.expectedOrigin;
  if (!stepExpectedOrigin && stepExpectedUrl) {
    try { stepExpectedOrigin = new URL(stepExpectedUrl).origin; } catch (e) {}
  }

  const currentActualUrl = page.url() || '';
  let currentActualOrigin = '';
  try { currentActualOrigin = new URL(currentActualUrl).origin; } catch (e) {}

  // Strict cross-domain safety check: NEVER resolve locators if active page is on a different origin
  if (stepExpectedOrigin && currentActualOrigin && currentActualOrigin !== 'about:blank' && stepExpectedOrigin.toLowerCase() !== currentActualOrigin.toLowerCase()) {
    const crossDomainMsg = `Cross-domain safety violation: Expected <${stepExpectedUrl || stepExpectedOrigin}> but active page is <${currentActualUrl}>`;
    console.error(`[Playback Engine] ${crossDomainMsg}`);
    return {
      success: false,
      error: crossDomainMsg
    };
  }

  // Exact URL match check (origin + path, ignoring volatile query params)
  if (stepExpectedUrl && /^https?:\/\//i.test(stepExpectedUrl) && action !== 'navigate') {
    if (!urlsMatchOriginAndPath(currentActualUrl, stepExpectedUrl)) {
      const normActual = currentActualUrl.replace(/\/[0-9a-fA-F-]{8,}/g, '/*').replace(/\/\d+/g, '/*');
      const normExpected = stepExpectedUrl.replace(/\/[0-9a-fA-F-]{8,}/g, '/*').replace(/\/\d+/g, '/*');
      if (normActual !== normExpected) {
        const urlWarning = `URL path advisory: expected <${stepExpectedUrl}> but active page is <${currentActualUrl}>`;
        console.warn(`[Playback Engine] ${urlWarning}`);
        stepWarnings.push(urlWarning);
      }
    }
  }

  // Ensure the page is completely ready before attempting to locate or interact with elements
  await ensurePageFullyReady(page, 8000);

  // Helper: Compute live coordinates and bounding box in viewport percentage
  const computeLiveCoords = async (loc: any) => {
    try {
      const box = await loc.boundingBox().catch(() => null);
      const vp = page.viewportSize() || { width: 1280, height: 720 };
      if (box && vp.width > 0 && vp.height > 0 && box.width > 0 && box.height > 0) {
        const xPct = Math.max(0.1, Math.min(99.5, (box.x / vp.width) * 100));
        const yPct = Math.max(0.1, Math.min(99.5, (box.y / vp.height) * 100));
        const wPct = Math.max(0.2, Math.min(99, (box.width / vp.width) * 100));
        const hPct = Math.max(0.2, Math.min(99, (box.height / vp.height) * 100));

        let cX = xPct + wPct / 2;
        let cY = yPct + hPct / 2;

        if (typeof step.offsetX === 'number' && typeof step.offsetY === 'number' && box.width > 0 && box.height > 0) {
          const relX = Math.max(1, Math.min(box.width - 1, step.offsetX));
          const relY = Math.max(1, Math.min(box.height - 1, step.offsetY));
          cX = Math.max(0.1, Math.min(99.5, ((box.x + relX) / vp.width) * 100));
          cY = Math.max(0.1, Math.min(99.5, ((box.y + relY) / vp.height) * 100));
        }

        return {
          coordinates: { x: cX, y: cY },
          targetBox: { x: xPct, y: yPct, width: wPct, height: hPct }
        };
      }
    } catch (e) {}
    return null;
  };

  // 0. Dedicated Handling for Scroll Action
  if (action === 'scroll') {
    const sx = Number(step.scrollX ?? step.x ?? 0) || 0;
    const sy = Number(step.scrollY ?? step.y ?? step.deltaY ?? (step.value && !isNaN(Number(step.value)) ? Number(step.value) : 400)) || 0;
    
    const primaryLoc = (step.locator?.primary?.value || step.selector || '').trim();
    if (primaryLoc && primaryLoc !== 'body' && primaryLoc !== 'html' && primaryLoc !== 'window') {
      const loc = page.locator(primaryLoc);
      const count = await loc.count().catch(() => 0);
      if (count >= 1) {
        await loc.first().scrollIntoViewIfNeeded({ timeout: 3000 });
        await page.waitForTimeout(100);
        const livePos = await computeLiveCoords(loc.first());
        return {
          success: true,
          coordinates: livePos?.coordinates || { x: 50, y: Math.min(90, Math.max(10, (sy / (page.viewportSize()?.height || 800)) * 100)) },
          targetBox: livePos?.targetBox || null
        };
      }
    }

    await page.evaluate(({ scrollXPos, scrollYPos }) => {
      window.scrollTo({ left: scrollXPos, top: scrollYPos, behavior: 'smooth' });
    }, { scrollXPos: sx, scrollYPos: sy }).catch(() => {});

    if (sy > 0 || sx > 0) {
      await page.mouse.wheel(sx, sy).catch(() => {});
    }
    
    await page.waitForFunction(({ targetY, targetX }) => {
      const atBottom = (window.innerHeight + window.scrollY) >= (document.documentElement.scrollHeight - 30);
      const atTargetY = Math.abs(window.scrollY - targetY) < 25;
      return atTargetY || atBottom;
    }, { targetY: sy, targetX: sx }, { timeout: 2500 }).catch(() => {});
    await page.waitForTimeout(100);

    const vp = page.viewportSize() || { width: 1280, height: 800 };
    const yPct = Math.min(90, Math.max(10, (sy / vp.height) * 100));

    return {
      success: true,
      coordinates: { x: 50, y: yPct },
      targetBox: null
    };
  }

  // Determine target context: page or specific iframe
  const stepFrameUrl = step.frameUrl || step.locator?.frameUrl;
  let targetContext: Page | Frame = page;
  if (stepFrameUrl) {
    const matchingFrame = page.frames().find(f => {
      const fUrl = f.url();
      return fUrl && (fUrl === stepFrameUrl || urlsMatchOriginAndPath(fUrl, stepFrameUrl));
    });
    if (matchingFrame) {
      targetContext = matchingFrame;
    } else {
      return {
        success: false,
        error: `Target iframe with URL <${stepFrameUrl}> not found on active page.`
      };
    }
  }

  const extractExpectedIdentity = (s: any) => {
    let expectedTag: string | undefined;
    let expectedRole: string | undefined;
    let expectedName: string | undefined;

    const structured = s.structuredLocator || s.locator?.structuredLocator || s.locator?.primary?.structuredLocator;
    const ev = structured?.evidence || s.locator?.structuredLocator?.evidence || s.locator?.primary?.structuredLocator?.evidence;
    if (ev) {
      if (ev.tagName) expectedTag = ev.tagName.toLowerCase();
      if (ev.role) expectedRole = ev.role.toLowerCase();
      if (ev.accessibleName || ev.placeholder || ev.text || ev.fullText) {
        expectedName = ev.accessibleName || ev.placeholder || ev.fullText || ev.text;
      }
    }

    const rawSel = (s.locator?.primary?.value || s.selector || '').trim();
    const pType = s.locator?.primary?.type || '';
    const pwStr = (s.locator?.primary?.playwright || '').trim();

    if (s.tagName && typeof s.tagName === 'string') {
      expectedTag = s.tagName.toLowerCase();
    } else if (!expectedTag) {
      const tagM = rawSel.match(/^([a-zA-Z][a-zA-Z0-9]*)(?:\[|#|\.|$)/);
      if (tagM && ['button', 'input', 'select', 'textarea', 'a', 'span', 'div', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'label', 'li', 'ul', 'ol', 'form', 'table'].includes(tagM[1].toLowerCase())) {
        expectedTag = tagM[1].toLowerCase();
      }
    }

    if (s.role && typeof s.role === 'string') {
      expectedRole = s.role.toLowerCase();
    } else if (!expectedRole && pType === 'role') {
      const roleM = rawSel.match(/^(button|link|textbox|checkbox|radio|combobox|option|heading|tab|menuitem)/i);
      if (roleM) expectedRole = roleM[1].toLowerCase();
      const pwRoleM = pwStr.match(/getByRole\(['"]([a-zA-Z]+)['"]/i);
      if (pwRoleM) expectedRole = pwRoleM[1].toLowerCase();
    } else if (!expectedRole && expectedTag) {
      if (expectedTag === 'button') expectedRole = 'button';
      else if (expectedTag === 'a') expectedRole = 'link';
      else if (expectedTag === 'select') expectedRole = 'combobox';
      else if (expectedTag === 'textarea') expectedRole = 'textbox';
    }

    // The structured locator's own name is the authoritative accessible name:
    // it was produced by the SAME algorithm playback re-computes below.
    // step.elementName is a display label derived from textContent, which
    // differs from innerText whenever markup has no whitespace between child
    // nodes (e.g. <h3>UI Practice</h3><p>Beginner</p> -> "UI PracticeBeginner"),
    // so it must never outrank the locator's name.
    const NAME_BEARING_STRATEGIES = ['role', 'label', 'placeholder', 'text', 'alt', 'title'];
    if (!expectedName && structured && structured.name) {
      const strat = structured.strategy === 'scope' ? structured.childStrategy : structured.strategy;
      if (strat && NAME_BEARING_STRATEGIES.includes(strat)) {
        expectedName = structured.name;
      }
    }
    if (!expectedName) {
      const pwNameEarly = pwStr.match(/name:\s*['"](.+?)['"]/);
      if (pwNameEarly) expectedName = pwNameEarly[1];
    }

    const rawName = (s.elementName || s.text || '').trim();
    if (!expectedName && rawName && rawName !== 'Unknown' && rawName !== 'Page' && rawName !== 'MainPage' && rawName !== 'TargetPage') {
      expectedName = rawName;
    }
    if (!expectedName) {
      const nameM = rawSel.match(/\[name=["']?([^"']+)["']?\]/);
      if (nameM) expectedName = nameM[1];
      const pwNameM = pwStr.match(/name:\s*['"](.+?)['"]/);
      if (pwNameM) expectedName = pwNameM[1];
    }

    return { expectedTag, expectedRole, expectedName };
  };

  const expectedIdentity = extractExpectedIdentity(step);

  const buildLocatorFromCandidate = (ctx: Page | Frame, cand: any, s: any): { loc: any; desc: string; targetIndex: number | null } => {
    let candNthIndex: number | null = null;
    if (typeof cand === 'object' && cand !== null && typeof cand.nthIndex === 'number') {
      candNthIndex = cand.nthIndex;
    }

    const structObj = (typeof cand === 'object' && cand !== null && cand.strategy) ? cand : (cand?.structuredLocator || null);

    if (structObj) {
      const desc = toPlaywrightScript(structObj);
      if (structObj.strategy === 'scope' && structObj.scope) {
        const root = ctx.locator(structObj.scope);
        if (structObj.childStrategy === 'role' && structObj.role) {
          return { loc: root.getByRole(structObj.role as any, { name: structObj.name || '', exact: structObj.exact !== false }), desc, targetIndex: candNthIndex };
        }
        if (structObj.childStrategy === 'placeholder') {
          return { loc: root.getByPlaceholder(structObj.name || '', { exact: true }), desc, targetIndex: candNthIndex };
        }
        if (structObj.childStrategy === 'label') {
          return { loc: root.getByLabel(structObj.name || '', { exact: true }), desc, targetIndex: candNthIndex };
        }
        if (structObj.childStrategy === 'testid') {
          return { loc: root.getByTestId(structObj.name || structObj.value || ''), desc, targetIndex: candNthIndex };
        }
        if (structObj.childStrategy === 'text') {
          return { loc: root.getByText(structObj.name || structObj.value || '', { exact: true }), desc, targetIndex: candNthIndex };
        }
        const childSel = structObj.childValue || structObj.value || (structObj.role ? `[role="${structObj.role}"]` : 'body');
        return { loc: root.locator(childSel), desc, targetIndex: candNthIndex };
      }

      switch (structObj.strategy) {
        case 'testid':
          return { loc: ctx.getByTestId(structObj.name || structObj.value || ''), desc, targetIndex: candNthIndex };
        case 'id': {
          const safeId = (structObj.value || structObj.name || '').replace(/[!"#$%&'()*+,./:;<=>?@[\\\]^`{|}~]/g, '\\$&');
          return { loc: ctx.locator(`#${safeId}`), desc, targetIndex: candNthIndex };
        }
        case 'role':
          return { loc: ctx.getByRole((structObj.role || 'button') as any, { name: structObj.name || '', exact: structObj.exact !== false }), desc, targetIndex: candNthIndex };
        case 'label':
          return { loc: ctx.getByLabel(structObj.name || structObj.value || '', { exact: true }), desc, targetIndex: candNthIndex };
        case 'placeholder':
          return { loc: ctx.getByPlaceholder(structObj.name || structObj.value || '', { exact: true }), desc, targetIndex: candNthIndex };
        case 'name':
          return { loc: ctx.locator(`[name="${structObj.value || structObj.name}"]`), desc, targetIndex: candNthIndex };
        case 'href':
          return { loc: ctx.locator(`a[href="${structObj.value || structObj.name}"]`), desc, targetIndex: candNthIndex };
        case 'text':
          return { loc: ctx.getByText(structObj.name || structObj.value || '', { exact: true }), desc, targetIndex: candNthIndex };
        case 'xpath': {
          const cleanXp = (structObj.value || '').replace(/^xpath=/, '');
          return { loc: ctx.locator(`xpath=${cleanXp}`), desc: `xpath=${cleanXp}`, targetIndex: candNthIndex };
        }
        case 'css':
        default:
          return { loc: ctx.locator(structObj.value || 'body'), desc, targetIndex: candNthIndex };
      }
    }

    const rawVal = typeof cand === 'string' ? cand : (cand?.value || cand?.playwright || s.selector || '').trim();
    const rawType = typeof cand === 'object' ? String(cand?.type || '').toLowerCase() : '';
    const pwStr = typeof cand === 'object' && cand?.playwright ? String(cand.playwright).trim() : '';

    const val = rawVal.replace(/\.nth\(\d+\)$/, '');
    const pwRoleMatch = val.match(/^(?:page\.)?getByRole\(['"](.+?)['"](?:,\s*\{\s*name:\s*['"](.+?)['"](?:,\s*exact:\s*(true|false)\s*)?\}\))?/i)
      || pwStr.match(/^(?:page\.)?getByRole\(['"](.+?)['"](?:,\s*\{\s*name:\s*['"](.+?)['"](?:,\s*exact:\s*(true|false)\s*)?\}\))?/i);
    const pwTextMatch = val.match(/^(?:page\.)?getByText\(['"](.+?)['"](?:,\s*\{\s*exact:\s*(true|false)\s*\})?\)/i)
      || pwStr.match(/^(?:page\.)?getByText\(['"](.+?)['"](?:,\s*\{\s*exact:\s*(true|false)\s*\})?\)/i);
    const pwLabelMatch = val.match(/^(?:page\.)?getByLabel\(['"](.+?)['"](?:,\s*\{\s*exact:\s*(true|false)\s*\})?\)/i)
      || pwStr.match(/^(?:page\.)?getByLabel\(['"](.+?)['"](?:,\s*\{\s*exact:\s*(true|false)\s*\})?\)/i);
    const pwPlaceholderMatch = val.match(/^(?:page\.)?getByPlaceholder\(['"](.+?)['"](?:,\s*\{\s*exact:\s*(true|false)\s*\})?\)/i)
      || pwStr.match(/^(?:page\.)?getByPlaceholder\(['"](.+?)['"](?:,\s*\{\s*exact:\s*(true|false)\s*\})?\)/i);
    const pwTestIdMatch = val.match(/^(?:page\.)?getByTestId\(['"](.+?)['"]\)/i)
      || pwStr.match(/^(?:page\.)?getByTestId\(['"](.+?)['"]\)/i);
    const pwLocatorMatch = val.match(/^(?:await\s+)?(?:page\.)?locator\(['"](.+?)['"]\)$/i)
      || pwStr.match(/^(?:await\s+)?(?:page\.)?locator\(['"](.+?)['"]\)$/i);
    const roleAttrMatch = val.match(/^(link|button|heading|textbox|checkbox|radio|combobox|option|tab|menuitem)\[name=["']?([^"']+)["']?\]$/i);

    if (pwRoleMatch) {
      const r = pwRoleMatch[1];
      const n = pwRoleMatch[2];
      const ex = pwRoleMatch[3] !== 'false';
      return { loc: n ? ctx.getByRole(r as any, { name: n, exact: ex }) : ctx.getByRole(r as any), desc: pwRoleMatch[0], targetIndex: candNthIndex };
    }
    if (pwTextMatch) {
      return { loc: ctx.getByText(pwTextMatch[1], { exact: pwTextMatch[2] !== 'false' }), desc: pwTextMatch[0], targetIndex: candNthIndex };
    }
    if (pwLabelMatch) {
      return { loc: ctx.getByLabel(pwLabelMatch[1], { exact: pwLabelMatch[2] !== 'false' }), desc: pwLabelMatch[0], targetIndex: candNthIndex };
    }
    if (pwPlaceholderMatch) {
      return { loc: ctx.getByPlaceholder(pwPlaceholderMatch[1], { exact: pwPlaceholderMatch[2] !== 'false' }), desc: pwPlaceholderMatch[0], targetIndex: candNthIndex };
    }
    if (pwTestIdMatch) {
      return { loc: ctx.getByTestId(pwTestIdMatch[1]), desc: pwTestIdMatch[0], targetIndex: candNthIndex };
    }
    if (pwLocatorMatch) {
      return { loc: ctx.locator(pwLocatorMatch[1]), desc: pwLocatorMatch[0], targetIndex: candNthIndex };
    }
    if (roleAttrMatch) {
      return { loc: ctx.getByRole(roleAttrMatch[1].toLowerCase() as any, { name: roleAttrMatch[2], exact: true }), desc: val, targetIndex: candNthIndex };
    }
    if (rawType === 'xpath' || val.startsWith('//') || val.startsWith('xpath=')) {
      const cleanXp = val.startsWith('xpath=') ? val.slice(6) : val;
      return { loc: ctx.locator(`xpath=${cleanXp}`), desc: `xpath=${cleanXp}`, targetIndex: candNthIndex };
    }
    if (rawType === 'id' || (val.startsWith('#') && !val.includes(' ') && !val.includes('>'))) {
      const idVal = val.startsWith('#') ? val.slice(1) : val;
      const escapedId = idVal.replace(/[!"#$%&'()*+,./:;<=>?@[\\\]^`{|}~]/g, '\\$&');
      return { loc: ctx.locator(`#${escapedId}`), desc: `#${escapedId}`, targetIndex: candNthIndex };
    }
    if (rawType === 'name') {
      return { loc: ctx.locator(`[name="${val}"]`), desc: `[name="${val}"]`, targetIndex: candNthIndex };
    }
    if (rawType === 'placeholder') {
      return { loc: ctx.getByPlaceholder(val, { exact: true }), desc: `getByPlaceholder('${val}')`, targetIndex: candNthIndex };
    }
    if (rawType === 'label' || rawType === 'aria-label') {
      const safeVal = val.replace(/"/g, '\\"');
      return { 
        loc: ctx.getByLabel(val, { exact: false }).or(ctx.locator(`[aria-label="${safeVal}"]`)).or(ctx.locator(`[aria-label="${safeVal}" i]`)), 
        desc: `getByLabel('${val}')`, 
        targetIndex: candNthIndex 
      };
    }
    if (rawType === 'role') {
      const rName = cand?.name || s.elementName || undefined;
      return {
        loc: rName ? ctx.getByRole((cand?.role || val || 'button') as any, { name: rName, exact: false }) : ctx.getByRole((cand?.role || val || 'button') as any),
        desc: `getByRole('${cand?.role || val}')`,
        targetIndex: candNthIndex
      };
    }
    if (rawType === 'title') {
      return { loc: ctx.locator(`[title="${val.replace(/"/g, '\\"')}" i]`), desc: `[title="${val}"]`, targetIndex: candNthIndex };
    }
    if (rawType === 'alt') {
      return { loc: ctx.locator(`img[alt="${val.replace(/"/g, '\\"')}" i]`), desc: `img[alt="${val}"]`, targetIndex: candNthIndex };
    }
    if (rawType === 'text') {
      return { loc: ctx.getByText(val, { exact: true }), desc: `getByText('${val}')`, targetIndex: candNthIndex };
    }
    if (rawType === 'data-testid' || rawType === 'testid') {
      return { loc: ctx.getByTestId(val), desc: `getByTestId('${val}')`, targetIndex: candNthIndex };
    }
    if (rawType === 'css') {
      return { loc: ctx.locator(val), desc: val, targetIndex: candNthIndex };
    }

    return { loc: ctx.locator(val || 'body'), desc: val || 'body', targetIndex: candNthIndex };
  };

  const candidateList: Array<{ cand: any; name: string }> = [];

  if (step.structuredLocator) {
    candidateList.push({ cand: step.structuredLocator, name: 'step.structuredLocator' });
  }
  if (step.locator?.structuredLocator) {
    candidateList.push({ cand: step.locator.structuredLocator, name: 'step.locator.structuredLocator' });
  }
  if (step.locator?.primary) {
    candidateList.push({ cand: step.locator.primary, name: 'primary' });
  }
  if (Array.isArray(step.locator?.alternatives)) {
    step.locator.alternatives.forEach((alt: any, idx: number) => {
      candidateList.push({ cand: alt, name: `alt[${idx}]` });
    });
  }
  if (Array.isArray(step.locator?.fallbacks)) {
    step.locator.fallbacks.forEach((fb: any, idx: number) => {
      candidateList.push({ cand: fb, name: `fallback[${idx}]` });
    });
  }
  if (step.scopedLocator) {
    candidateList.push({ cand: step.scopedLocator, name: 'scopedLocator' });
  }
  if (step.selector && !candidateList.some(c => c.cand === step.selector || c.cand?.value === step.selector)) {
    candidateList.push({ cand: step.selector, name: 'selector' });
  }

  const structured = step.structuredLocator || step.locator?.structuredLocator || step.locator?.primary?.structuredLocator;

  // A locator built from getByRole/getByLabel/getByPlaceholder/getByText/
  // getByAltText/getByTitle has ALREADY matched on the accessible name inside
  // Playwright. Re-verifying that name against our own re-computation can only
  // produce false failures, so such a resolution is treated as name-verified.
  const matchesNameInsideLocator = (desc: string) =>
    /getBy(Role|Label|Placeholder|Text|AltText|Title)\s*\(/.test(desc || '');

  // Pre-build locators for ALL candidates so alternatives and fallbacks are actively tried
  const builtCandidates: Array<{ loc: any; desc: string; targetIndex: number | null; name: string; cand: any; nameBearing: boolean }> = [];
  for (const c of candidateList) {
    try {
      const b = buildLocatorFromCandidate(targetContext, c.cand, step);
      if (b && b.loc) {
        builtCandidates.push({ ...b, name: c.name, cand: c.cand, nameBearing: matchesNameInsideLocator(b.desc) });
      }
    } catch (bErr: any) {}
  }

  const recordedLocators = [
    step.structuredLocator,
    step.locator?.structuredLocator,
    step.locator?.primary,
    step.locator?.primary?.structuredLocator,
    ...(Array.isArray(step.locator?.alternatives) ? step.locator.alternatives : []),
    ...(Array.isArray(step.locator?.fallbacks) ? step.locator.fallbacks : [])
  ];
  const recordedTargetName = [
    step.elementName,
    step.text,
    step.value,
    step.placeholder,
    step.selector,
    ...recordedLocators.flatMap((candidate: any) => [
      candidate?.name,
      candidate?.value,
      candidate?.text,
      candidate?.accessibleName,
      candidate?.playwright
    ])
  ].filter((part): part is string => typeof part === 'string').join(' ');
  if (['click', 'dblclick'].includes(action) && /yes[\s,]*proceed/i.test(recordedTargetName)) {
    const proceedName = /yes[\s,]*proceed/i;
    builtCandidates.unshift(
      {
        loc: targetContext.getByRole('button', { name: proceedName }),
        desc: 'getByRole("button", { name: /yes proceed/i })',
        targetIndex: null,
        name: 'yes-proceed-button',
        cand: recordedTargetName,
        nameBearing: true
      },
      {
        loc: targetContext.locator('button').filter({ hasText: proceedName }),
        desc: 'button:has-text(/yes proceed/i)',
        targetIndex: null,
        name: 'yes-proceed-button-text',
        cand: recordedTargetName,
        nameBearing: true
      },
      {
        loc: targetContext.getByText(proceedName),
        desc: 'getByText(/yes proceed/i)',
        targetIndex: null,
        name: 'yes-proceed-text',
        cand: recordedTargetName,
        nameBearing: true
      }
    );
  }

  // If step.elementName exists and is not already covered, add smart semantic helpers
  if (step.elementName) {
    const elN = step.elementName.trim();
    if (elN && !builtCandidates.some(b => b.desc.includes(elN))) {
      try {
        if (['click', 'dblclick'].includes(action)) {
          builtCandidates.push({
            loc: targetContext.getByRole('button', { name: elN, exact: false })
              .or(targetContext.getByLabel(elN, { exact: false }))
              .or(targetContext.getByText(elN, { exact: false })),
            desc: `semantic-button("${elN}")`,
            targetIndex: null,
            name: 'semantic-button',
            cand: elN,
            nameBearing: true
          });
        } else if (['fill', 'type'].includes(action)) {
          builtCandidates.push({
            loc: targetContext.getByRole('textbox', { name: elN, exact: false })
              .or(targetContext.getByPlaceholder(elN, { exact: false }))
              .or(targetContext.getByLabel(elN, { exact: false })),
            desc: `semantic-input("${elN}")`,
            targetIndex: null,
            name: 'semantic-input',
            cand: elN,
            nameBearing: true
          });
        }
      } catch (e) {}
    }
  }

  // Adaptive readiness polling: verify element matching across all candidates
  const maxPollMs = 6000;
  const pollIntervalMs = 150;
  const pollStartTime = Date.now();

  const recordedMatchCount = Number(
    structured?.matchCount ?? step.locator?.primary?.matchCount ?? 0
  ) || 0;

  let resolvedLoc: any = null;
  let resolvedByFallback = false;
  let resolvedNameAlreadyMatched = false;
  let resolutionNote = '';
  let lastCount = 0;
  let locDesc = builtCandidates[0]?.desc || step.selector || 'element';

  while (Date.now() - pollStartTime < maxPollMs) {
    if (page.isClosed()) break;

    for (let cIdx = 0; cIdx < builtCandidates.length; cIdx++) {
      const item = builtCandidates[cIdx];
      let count = 0;
      try {
        count = await item.loc.count();
      } catch (countErr: any) {
        continue;
      }
      lastCount = count;

      if (count === 1) {
        const isVis = await item.loc.isVisible().catch(() => false);
        if (isVis) {
          resolvedLoc = item.loc;
          locDesc = item.desc;
          resolvedNameAlreadyMatched = item.nameBearing;
          resolutionNote = `resolved using ${item.name} ("${item.desc}")`;
          if (cIdx > 0) resolvedByFallback = true;
          break;
        }
      } else if (count > 1) {
        if (item.targetIndex !== null && count > item.targetIndex) {
          const cand = item.loc.nth(item.targetIndex);
          if (await cand.isVisible().catch(() => false)) {
            resolvedLoc = cand;
            locDesc = item.desc;
            resolvedNameAlreadyMatched = item.nameBearing;
            resolutionNote = `resolved using ${item.name} ("${item.desc}") to recorded index ${item.targetIndex} of ${count} matches`;
            resolvedByFallback = true;
            break;
          }
        }
        for (let m = 0; m < Math.min(count, 10); m++) {
          const cand = item.loc.nth(m);
          if (await cand.isVisible().catch(() => false)) {
            resolvedLoc = cand;
            locDesc = item.desc;
            resolvedNameAlreadyMatched = item.nameBearing;
            resolvedByFallback = true;
            resolutionNote = `resolved using ${item.name} ("${item.desc}") (first visible match index ${m} of ${count})`;
            break;
          }
        }
        if (resolvedLoc) break;
      }
    }

    if (resolvedLoc) break;
    await page.waitForTimeout(pollIntervalMs);
  }

  if (!resolvedLoc) {
    // Coordinate fallback for click/fill before failing
    const cx = Math.round(step.coordinates?.x ?? step.viewportX ?? step.x ?? (step.targetBox ? step.targetBox.x + (step.targetBox.width || 0) / 2 : 0));
    const cy = Math.round(step.coordinates?.y ?? step.viewportY ?? step.y ?? (step.targetBox ? step.targetBox.y + (step.targetBox.height || 0) / 2 : 0));
    if (cx > 0 && cy > 0) {
      if (['click', 'dblclick'].includes(action)) {
        console.log(`[Playback Engine] Candidate locators unresolved; executing coordinate click fallback at (${cx}, ${cy})`);
        if (action === 'dblclick') {
          await page.mouse.dblclick(cx, cy);
        } else {
          await page.mouse.click(cx, cy);
        }
        return {
          success: true,
          warning: `Executed via viewport coordinate fallback (${cx}, ${cy})`,
          coordinates: { x: cx, y: cy },
          targetBox: step.targetBox || null
        };
      } else if (['fill', 'type'].includes(action)) {
        console.log(`[Playback Engine] Candidate locators unresolved; focusing via coordinate click at (${cx}, ${cy}) and typing`);
        await page.mouse.click(cx, cy);
        await page.waitForTimeout(100);
        await page.keyboard.press('Control+A').catch(() => {});
        await page.keyboard.press('Backspace').catch(() => {});
        const valToEnter = valueToFill !== undefined ? String(valueToFill) : (step.value !== undefined ? String(step.value) : '');
        await page.keyboard.type(valToEnter);
        return {
          success: true,
          warning: `Executed via coordinate focus and keyboard type at (${cx}, ${cy})`,
          coordinates: { x: cx, y: cy },
          targetBox: step.targetBox || null
        };
      }
    }

    return {
      success: false,
      error: `AMBIGUOUS-RESOLVE-V1: ${builtCandidates.length} candidate locators tested (last: "${locDesc}", ${lastCount} match(es)) but none were visible on page <${page.url()}> within ${maxPollMs}ms.`
    };
  }

  if (resolutionNote) {
    console.log(`[Playback Engine] ${locDesc}: ${resolutionNote}`);
  }

  // IDENTITY VERIFICATION BEFORE ACTING:
  const liveIdentity = await resolvedLoc.evaluate((el: HTMLElement) => {
    const tag = el.tagName.toLowerCase();
    const explicitRole = el.getAttribute('role');
    let role = explicitRole ? explicitRole.toLowerCase() : '';
    if (!role) {
      if (tag === 'button' || (tag === 'input' && ['button', 'submit', 'reset'].includes((el as HTMLInputElement).type))) {
        role = 'button';
      } else if (tag === 'a' && el.hasAttribute('href')) {
        role = 'link';
      } else if (tag === 'input' && ['checkbox'].includes((el as HTMLInputElement).type)) {
        role = 'checkbox';
      } else if (tag === 'input' && ['radio'].includes((el as HTMLInputElement).type)) {
        role = 'radio';
      } else if (tag === 'select') {
        role = 'combobox';
      } else if (tag === 'input' || tag === 'textarea') {
        role = 'textbox';
      } else if (/^h[1-6]$/.test(tag)) {
        role = 'heading';
      } else {
        role = 'generic';
      }
    }

    let name = el.getAttribute('aria-label') || '';
    if (!name && el.getAttribute('aria-labelledby')) {
      const labelEl = document.getElementById(el.getAttribute('aria-labelledby')!);
      if (labelEl) name = labelEl.textContent?.trim() || '';
    }
    if (!name && el.getAttribute('title')) {
      name = el.getAttribute('title') || '';
    }
    if (!name && el.getAttribute('placeholder')) {
      name = el.getAttribute('placeholder') || '';
    }
    if (!name && 'labels' in el && (el as any).labels && (el as any).labels.length > 0) {
      name = (el as any).labels[0].textContent?.trim() || '';
    }
    if (!name && ('value' in el) && (el as HTMLInputElement).type && ['button', 'submit', 'reset'].includes((el as HTMLInputElement).type)) {
      name = (el as HTMLInputElement).value || '';
    }
    if (!name) {
      name = el.innerText?.trim() || el.textContent?.trim() || '';
    }
    name = name.replace(/\s+/g, ' ').trim();

    return { tag, role, accessibleName: name };
  });

  const stepDesc = step.elementName || locDesc;

  if (expectedIdentity.expectedTag) {
    const expT = expectedIdentity.expectedTag.toLowerCase();
    const actT = liveIdentity.tag.toLowerCase();
    const isButtonLike = (t: string, r: string) => ['button', 'input', 'a', 'svg', 'path', 'span', 'i', 'img', 'div'].includes(t) || r === 'button' || r === 'link';
    const isCompatibleButton = isButtonLike(expT, expectedIdentity.expectedRole || '') && isButtonLike(actT, liveIdentity.role);
    if (expT !== actT && !isCompatibleButton) {
      // Advisory only: identity verification never halts playback.
      stepWarnings.push(`Identity verification note: expected tag <${expT}>, resolved to <${actT}>`);
    }
  }

  if (expectedIdentity.expectedRole) {
    const expR = expectedIdentity.expectedRole.toLowerCase();
    const actR = liveIdentity.role.toLowerCase();
    if (actR !== 'generic' && actR !== expR) {
      // Advisory only: identity verification never halts playback.
      stepWarnings.push(`Identity verification note: expected role "${expR}", resolved to "${actR}"`);
    }
  }

  if (expectedIdentity.expectedName && !resolvedNameAlreadyMatched) {
    // Whitespace-insensitive comparison: textContent and innerText disagree on
    // inter-element whitespace ("UI PracticeBeginner" vs "UI Practice Beginner"),
    // which is a difference in how the name was READ, not a different element.
    const collapse = (v: string) => v.replace(/\s+/g, '').trim().toLowerCase();
    const normExp = collapse(expectedIdentity.expectedName);
    const normAct = collapse(liveIdentity.accessibleName);
    if (normAct && normExp && normAct !== normExp && !normAct.includes(normExp) && !normExp.includes(normAct)) {
      // Advisory only: identity verification never halts playback.
      stepWarnings.push(`Identity verification note: expected name "${expectedIdentity.expectedName}", resolved to "${liveIdentity.accessibleName}"`);
    }
  }

  // COORDINATE VERIFICATION (Advisory check):
  if (typeof step.x === 'number' && typeof step.y === 'number' && step.x > 0 && step.y > 0) {
    const liveVp = page.viewportSize();
    const recVp = step.recordedViewport;
    const vpMismatch = recVp && liveVp && (recVp.width !== liveVp.width || recVp.height !== liveVp.height);

    if (!vpMismatch) {
      const checkX = Math.round(step.viewportX ?? step.x);
      const checkY = Math.round(step.viewportY ?? step.y);

      const pointVerification = await page.evaluate(({ px, py }) => {
        const el = document.elementFromPoint(px, py);
        if (!el) return { matches: false, tag: 'none', name: 'none' };
        const tag = el.tagName.toLowerCase();
        const htmlEl = el as HTMLElement;
        const name = el.getAttribute('aria-label') || htmlEl.innerText?.slice(0, 30)?.trim() || el.textContent?.slice(0, 30)?.trim() || el.getAttribute('name') || '';
        return { matches: true, tag, name };
      }, { px: checkX, py: checkY }).catch(() => null);

      if (pointVerification && pointVerification.matches) {
        const isContained = await resolvedLoc.evaluate((targetEl: HTMLElement, { px, py }: { px: number; py: number }) => {
          const elAtPoint = document.elementFromPoint(px, py);
          return elAtPoint ? (targetEl === elAtPoint || targetEl.contains(elAtPoint) || elAtPoint.contains(targetEl)) : false;
        }, { px: checkX, py: checkY }).catch(() => true);

        if (!isContained) {
          const coordWarning = `Coordinate check advisory: element at point (${checkX}, ${checkY}) is <${pointVerification.tag}> ("${pointVerification.name}"), which differs from resolved element <${liveIdentity.tag}> ("${liveIdentity.accessibleName}").`;
          console.warn(`[Playback Engine] ${coordWarning}`);
          stepWarnings.push(coordWarning);
        }
      }
    } else {
      console.log(`[Playback Engine] Skipped coordinate verification due to viewport size mismatch (recorded: ${recVp?.width}x${recVp?.height}, live: ${liveVp?.width}x${liveVp?.height})`);
    }
  }

  // Scroll into view & compute live coordinates for visual telemetry
  await resolvedLoc.scrollIntoViewIfNeeded({ timeout: 3000 }).catch(() => {});
  const livePos = await computeLiveCoords(resolvedLoc);

  // INTERACTION & OUTCOME VERIFICATION:
  if (['fill', 'type'].includes(action)) {
    const valToEnter = valueToFill !== undefined ? String(valueToFill) : (step.value !== undefined ? String(step.value) : '');
    try {
      await resolvedLoc.fill(valToEnter, { timeout: 4000, strict: false });
    } catch (fillErr: any) {
      console.warn(`[Playback Engine] Standard fill encountered error (${fillErr?.message || fillErr}). Retrying with force...`);
      try {
        await resolvedLoc.fill(valToEnter, { timeout: 2500, force: true, strict: false });
      } catch {
        await resolvedLoc.evaluate((el: any, val: string) => {
          if (typeof el.focus === 'function') el.focus();
          if ('value' in el) el.value = val;
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        }, valToEnter).catch(() => {});
      }
    }
    await page.waitForTimeout(50);

    const actualVal = await resolvedLoc.inputValue({ timeout: 2000 }).catch(async () => {
      return await resolvedLoc.evaluate((el: any) => 'value' in el ? el.value : el.textContent || '');
    });

    const normActual = String(actualVal || '').replace(/[^a-zA-Z0-9]/g, '');
    const normExpected = String(valToEnter).replace(/[^a-zA-Z0-9]/g, '');

    if (normActual !== normExpected && actualVal !== valToEnter) {
      const fillWarning = `Outcome check advisory: expected value "${valToEnter}", but live element has value "${actualVal}".`;
      console.warn(`[Playback Engine] ${fillWarning}`);
      stepWarnings.push(fillWarning);
    }

    return {
      success: true,
      warning: stepWarnings.length > 0 ? stepWarnings.join('; ') : undefined,
      coordinates: livePos?.coordinates || null,
      targetBox: livePos?.targetBox || null
    };
  } else if (['click', 'dblclick'].includes(action)) {
    const urlBeforeClick = page.url();
    await page.evaluate(() => {
      (window as any).__automatiqa_dom_mutated = false;
      const obs = new MutationObserver(() => {
        (window as any).__automatiqa_dom_mutated = true;
      });
      obs.observe(document.documentElement, { attributes: true, childList: true, subtree: true, characterData: true });
      setTimeout(() => obs.disconnect(), 3000);
    });

    const clickOptions: any = { timeout: 5000, strict: false };
    if (typeof step.offsetX === 'number' && typeof step.offsetY === 'number' && step.offsetX > 0 && step.offsetY > 0) {
      clickOptions.position = { x: Math.round(step.offsetX), y: Math.round(step.offsetY) };
    }

    // A click on a checkbox/radio, or on its label, means "tick this box".
    // Custom boxes hide the real input, and a label's centre can be a link
    // ("I accept the Terms of Use") or, when the recording panel was narrower,
    // the recorded spot can fall outside the label. Click a safe spot and
    // confirm the box really changed.
    const toggle = action === 'click' ? await findToggleControl(resolvedLoc) : null;
    if (toggle) {
      delete clickOptions.position;
      if (toggle.isLabel && toggle.safePoint) clickOptions.position = toggle.safePoint;
    }

    if (action === 'dblclick') {
      try {
        await resolvedLoc.dblclick(clickOptions);
      } catch (dblErr: any) {
        console.warn(`[Playback Engine] Standard dblclick encountered error (${dblErr?.message || dblErr}). Retrying with force/DOM dispatch...`);
        try {
          await resolvedLoc.dblclick({ ...clickOptions, force: true, timeout: 2500 });
        } catch {
          await resolvedLoc.evaluate((el: HTMLElement) => {
            el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
          }).catch(() => {});
        }
      }
    } else {
      try {
        await resolvedLoc.click(clickOptions);
      } catch (clickErr: any) {
        console.warn(`[Playback Engine] Standard click encountered error (${clickErr?.message || clickErr}). Retrying with force: true...`);
        try {
          await resolvedLoc.click({ ...clickOptions, force: true, timeout: 3000 });
        } catch (forceErr: any) {
          console.warn(`[Playback Engine] Forced click timed out (${forceErr?.message || forceErr}). Falling back to DOM click dispatch...`);
          await resolvedLoc.evaluate((el: HTMLElement) => {
            el.click();
          }).catch(() => {});
        }
      }
    }

    if (toggle) {
      const toggleWarning = await ensureToggleState(toggle, stepDesc);
      if (toggleWarning) {
        console.warn(`[Playback Engine] ${toggleWarning}`);
        stepWarnings.push(toggleWarning);
      }
    }

    // Page loads after the click are waited for by the step loop; here only
    // let the page react so the outcome check sees the change.
    await waitForDomQuiet(page, 120, 800);

    // If the page was replaced, the check cannot run: that itself is a change.
    const hasObservableChange = page.url() !== urlBeforeClick || await page.evaluate((prevUrl) => {
      const urlChanged = window.location.href !== prevUrl;
      const domMutated = Boolean((window as any).__automatiqa_dom_mutated);
      const activeEl = document.activeElement;
      const focusChanged = activeEl && activeEl !== document.body && activeEl !== document.documentElement;
      return urlChanged || domMutated || Boolean(focusChanged);
    }, urlBeforeClick).catch(() => true);

    if (!hasObservableChange) {
      const clickWarning = `Click outcome check advisory: no observable DOM mutation/URL/focus change after click on "${stepDesc}".`;
      console.warn(`[Playback Engine] ${clickWarning}`);
      stepWarnings.push(clickWarning);
    }

    return {
      success: true,
      warning: stepWarnings.length > 0 ? stepWarnings.join('; ') : undefined,
      coordinates: livePos?.coordinates || null,
      targetBox: livePos?.targetBox || null
    };
  } else if (action === 'check') {
    try {
      await resolvedLoc.check({ timeout: 4000, strict: false });
    } catch {
      try {
        await resolvedLoc.check({ timeout: 2000, force: true, strict: false });
      } catch {
        await resolvedLoc.evaluate((el: HTMLInputElement) => {
          el.checked = true;
          el.dispatchEvent(new Event('change', { bubbles: true }));
        }).catch(() => {});
      }
    }
    await page.waitForTimeout(50);
    const isChecked = await resolvedLoc.isChecked({ timeout: 2000 }).catch(() => true);
    if (!isChecked) {
      const checkWarning = `Check outcome advisory: element "${stepDesc}" was not checked.`;
      console.warn(`[Playback Engine] ${checkWarning}`);
      stepWarnings.push(checkWarning);
    }
    return {
      success: true,
      warning: stepWarnings.length > 0 ? stepWarnings.join('; ') : undefined,
      coordinates: livePos?.coordinates || null,
      targetBox: livePos?.targetBox || null
    };
  } else if (action === 'uncheck') {
    try {
      await resolvedLoc.uncheck({ timeout: 4000, strict: false });
    } catch {
      try {
        await resolvedLoc.uncheck({ timeout: 2000, force: true, strict: false });
      } catch {
        await resolvedLoc.evaluate((el: HTMLInputElement) => {
          el.checked = false;
          el.dispatchEvent(new Event('change', { bubbles: true }));
        }).catch(() => {});
      }
    }
    await page.waitForTimeout(50);
    const isChecked = await resolvedLoc.isChecked({ timeout: 2000 }).catch(() => false);
    if (isChecked) {
      const uncheckWarning = `Uncheck outcome advisory: element "${stepDesc}" remains checked.`;
      console.warn(`[Playback Engine] ${uncheckWarning}`);
      stepWarnings.push(uncheckWarning);
    }
    return {
      success: true,
      warning: stepWarnings.length > 0 ? stepWarnings.join('; ') : undefined,
      coordinates: livePos?.coordinates || null,
      targetBox: livePos?.targetBox || null
    };
  } else if (['select', 'selectOption'].includes(action)) {
    const optionVal = valueToFill !== undefined ? String(valueToFill) : (step.value !== undefined ? String(step.value) : '');
    try {
      await resolvedLoc.selectOption(optionVal, { timeout: 4000 });
    } catch {
      try {
        await resolvedLoc.selectOption(optionVal, { timeout: 2000, force: true });
      } catch {
        await resolvedLoc.evaluate((el: HTMLSelectElement, val: string) => {
          el.value = val;
          el.dispatchEvent(new Event('change', { bubbles: true }));
        }, optionVal).catch(() => {});
      }
    }
    await page.waitForTimeout(50);

    if (optionVal) {
      const selectedVal = await resolvedLoc.inputValue({ timeout: 1500 }).catch(() => '');
      const selectedText = await resolvedLoc.evaluate((el: HTMLSelectElement) => el.options[el.selectedIndex]?.text || '').catch(() => '');
      if (selectedVal !== optionVal && selectedText !== optionVal) {
        const selectWarning = `Select outcome advisory for "${stepDesc}": expected "${optionVal}", but live selection is "${selectedText || selectedVal}".`;
        console.warn(`[Playback Engine] ${selectWarning}`);
        stepWarnings.push(selectWarning);
      }
    }

    return {
      success: true,
      warning: stepWarnings.length > 0 ? stepWarnings.join('; ') : undefined,
      coordinates: livePos?.coordinates || null,
      targetBox: livePos?.targetBox || null
    };
  } else if (action === 'hover') {
    try {
      await resolvedLoc.hover({ timeout: 3000 });
    } catch {
      await resolvedLoc.hover({ timeout: 2000, force: true }).catch(() => {});
    }
    return {
      success: true,
      warning: stepWarnings.length > 0 ? stepWarnings.join('; ') : undefined,
      coordinates: livePos?.coordinates || null,
      targetBox: livePos?.targetBox || null
    };
  } else if (action === 'focus') {
    try {
      await resolvedLoc.focus({ timeout: 3000 });
    } catch {
      await resolvedLoc.evaluate((el: HTMLElement) => {
        if (typeof el.focus === 'function') el.focus();
      }).catch(() => {});
    }
    return {
      success: true,
      warning: stepWarnings.length > 0 ? stepWarnings.join('; ') : undefined,
      coordinates: livePos?.coordinates || null,
      targetBox: livePos?.targetBox || null
    };
  } else if (action === 'clear') {
    await resolvedLoc.fill('', { timeout: 3000, strict: false });
    const valAfterClear = await resolvedLoc.inputValue({ timeout: 1500 }).catch(() => '');
    if (valAfterClear !== '') {
      const clearWarning = `Clear outcome advisory for "${stepDesc}": element value is not empty.`;
      console.warn(`[Playback Engine] ${clearWarning}`);
      stepWarnings.push(clearWarning);
    }
    return {
      success: true,
      warning: stepWarnings.length > 0 ? stepWarnings.join('; ') : undefined,
      coordinates: livePos?.coordinates || null,
      targetBox: livePos?.targetBox || null
    };
  }

  return {
    success: true,
    warning: stepWarnings.length > 0 ? stepWarnings.join('; ') : undefined,
    coordinates: livePos?.coordinates || null,
    targetBox: livePos?.targetBox || null
  };
}

export function registerPlaybackRoutes(app: Express, options: PlaybackEngineOptions) {
  const playbackOtpWaiters = new Map<string, (otp: string) => void>();
  const activePlaybackSessions = new Set<string>();
  const queuedPlaybackOtps = new Map<string, string>();
  const persistentPlaybackSessions = new Map<string, PersistentPlaybackSession>();
  const playbackSessionCloseRequests = new Set<string>();
  const closePersistentPlaybackSession = async (sessionId: string) => {
    const session = persistentPlaybackSessions.get(sessionId);
    if (!session) return;
    persistentPlaybackSessions.delete(sessionId);
    if (session.idleTimer) clearTimeout(session.idleTimer);
    await (session.ownsBrowser ? session.browser.close() : session.context.close()).catch(error => {
      console.error(`[Playback Engine] Failed to close retained browser session ${sessionId}:`, error);
    });
  };
  const sharedBrowser = options.reuseHeadlessBrowser
    ? createSharedBrowserPool(() => options.launchBrowser({ headless: true }), message => console.log(`[Playback Engine] ${message}`))
    : null;
  // Start it now, so the first playback does not wait for a cold browser.
  if (sharedBrowser) setTimeout(() => sharedBrowser.warm(), 1500);

  // Real-time Backend Playwright Playback Execution Engine
  app.post('/api/run-playback/otp', (req, res) => {
    const sessionId = String(req.body?.sessionId || '');
    const otp = req.body?.cancel ? '\u0000CANCEL' : req.body?.continue ? '\u0000CONTINUE' : String(req.body?.otp || '').trim();
    if (!['\u0000CANCEL', '\u0000CONTINUE'].includes(otp) && !/^\d{4,8}$/.test(otp)) return res.status(400).json({ error: 'Enter a 4 to 8 digit code.' });
    const resolveOtp = playbackOtpWaiters.get(sessionId);
    if (resolveOtp) {
      playbackOtpWaiters.delete(sessionId);
      resolveOtp(otp);
      return res.json({ success: true });
    }
    if (activePlaybackSessions.has(sessionId)) {
      queuedPlaybackOtps.set(sessionId, otp);
      return res.json({ success: true, queued: true });
    }
    return res.status(410).json({ error: 'Playback session has ended. Replay the flow to enter a fresh OTP.' });
  });

  app.post('/api/run-playback/session/close', async (req, res) => {
    const sessionId = String(req.body?.sessionId || '');
    if (!sessionId) return res.status(400).json({ error: 'Playback session ID is required.' });
    if (activePlaybackSessions.has(sessionId)) playbackSessionCloseRequests.add(sessionId);
    await closePersistentPlaybackSession(sessionId);
    res.json({ success: true });
  });

  app.post("/api/run-playback", async (req, res) => {
    const { 
      steps, 
      initialUrl, 
      browser: browserType, 
      viewport, 
      isHeadless, 
      stream,
      projectId,
      projectName,
      jiraConfig,
      githubConfig,
      slackConfig,
      appUrl,
      syntheticUsers
    } = req.body;
    const playbackSessionId = String(req.body?.playbackSessionId || '');
    const retainBrowserSession = req.body?.retainBrowserSession === true && playbackSessionId.length > 0;
    const startStepIndex = Math.max(0, Math.min(steps?.length || 0, Number(req.body?.startStepIndex) || 0));
    const repeatFromStepIndex = Math.max(0, Math.min(steps?.length || 0, Number(req.body?.repeatFromStepIndex) || 0));
    const otpTimeoutMs = Math.max(30000, Math.min(600000, Number(req.body?.otpTimeoutMs) || 300000));
    // A cloud server has no screen, so nobody could type a code into its browser.
    const manualOtpInBrowser = req.body?.otpEntryMode === 'live_browser' && options.hasScreen;
    if (!steps || !Array.isArray(steps) || steps.length === 0) {
      return res.status(400).json({ error: "Steps array is required" });
    }
    if (playbackSessionId) activePlaybackSessions.add(playbackSessionId);

    const isStreaming = stream === true || req.headers.accept?.includes('text/event-stream');
    if (isStreaming) {
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
      if (res.flushHeaders) res.flushHeaders();

      res.on('error', (err) => {
        console.error("[Playback Engine] client stream closed with error:", err);
      });
      res.on('close', () => {
        console.log("[Playback Engine] client stream closed before completion");
        const resolvePendingOtp = playbackOtpWaiters.get(playbackSessionId);
        if (resolvePendingOtp) {
          playbackOtpWaiters.delete(playbackSessionId);
          resolvePendingOtp('\u0000CANCEL');
        }
      });
    }

    const sendEvent = (eventType: string, data: any) => {
      if (isStreaming) {
        res.write(`data: ${JSON.stringify({ type: eventType, ...data })}\n\n`);
      }
    };

    // Emit initial engine_start event immediately
    sendEvent('engine_start', { stepCount: steps.length, browser: browserType, viewport });

    console.log(`[Playback Engine] Executing playback for ${steps.length} steps (streaming: ${isStreaming}). Initial URL: ${initialUrl || 'auto'}`);

    let browser: Browser | null = null;
    let context: BrowserContext | null = null;
    let persistentPage: Page | null = null;
    let persistentPageMap: Map<string, Page> | null = null;
    let playbackPageListener: ((newPage: Page) => void) | null = null;
    let playbackResponseListeners: Array<{ page: Page; listener: (response: PlaywrightResponse) => void }> = [];
    let retainSessionAfterRequest = retainBrowserSession;
    // False while this playback uses the shared browser: then only its context is closed.
    let ownsBrowser = true;
    const existingPersistentSession = playbackSessionId ? persistentPlaybackSessions.get(playbackSessionId) : undefined;
    const reuseBrowserSession = Boolean(existingPersistentSession?.browser.isConnected());
    if (existingPersistentSession?.idleTimer) clearTimeout(existingPersistentSession.idleTimer);
    if (existingPersistentSession && !reuseBrowserSession) {
      await closePersistentPlaybackSession(playbackSessionId);
    }

    try {
      let width = 1280;
      let height = 800;
      if (viewport && typeof viewport === 'string' && viewport.includes('x')) {
        const parts = viewport.split('x');
        width = parseInt(parts[0], 10) || 1280;
        height = parseInt(parts[1], 10) || 800;
      }

      if (reuseBrowserSession && existingPersistentSession) {
        browser = existingPersistentSession.browser;
        context = existingPersistentSession.context;
        persistentPage = existingPersistentSession.page;
        ownsBrowser = existingPersistentSession.ownsBrowser;
      } else {
        try {
          const headless = manualOtpInBrowser ? false : isHeadless !== false;
          if (sharedBrowser && headless) {
            const launchStartedAt = Date.now();
            browser = await sharedBrowser.get().catch(sharedErr => {
              console.warn('[Playback Engine] Shared browser unavailable; starting a separate one:', sharedErr?.message || sharedErr);
              return null;
            });
            if (browser) {
              ownsBrowser = false;
              console.log(`[Playback Engine] Using the warm shared browser (${Date.now() - launchStartedAt} ms).`);
            }
          }
          if (!browser) browser = await options.launchBrowser({ headless });
        } catch (browserErr: any) {
          console.error("[Playback Engine] Playwright launch error:", browserErr);
          if (isStreaming) {
            sendEvent('error', { error: `Failed to launch browser engine: ${browserErr.message || String(browserErr)}` });
            return res.end();
          } else {
            return res.status(500).json({ success: false, error: `Failed to launch browser engine: ${browserErr.message || String(browserErr)}` });
          }
        }
      }

      const isMobile = browserType === 'mobile_chrome' || browserType === 'mobile_safari';
      const userAgent = browserType === 'firefox' 
        ? 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:125.0) Gecko/20100101 Firefox/125.0'
        : browserType === 'safari' || browserType === 'mobile_safari'
        ? 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.3.1 Mobile/15E148 Safari/604.1'
        : 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

      if (!context) {
        if (!browser) throw new Error('Playback browser failed to initialize.');
        const contextOptions = {
          viewport: { width, height },
          deviceScaleFactor: isMobile ? 2 : 1,
          isMobile,
          hasTouch: isMobile,
          userAgent: options.keepBrowserIdentity && browserType !== 'firefox' && browserType !== 'safari' && !isMobile ? undefined : userAgent,
          ignoreHTTPSErrors: true
        };
        try {
          context = await browser.newContext(contextOptions);
        } catch (contextErr: any) {
          if (ownsBrowser) throw contextErr;
          // The shared browser closed just now: run this playback in its own browser.
          console.warn('[Playback Engine] Shared browser could not open a context; starting a separate one:', contextErr?.message || contextErr);
          browser = await options.launchBrowser({ headless: true });
          ownsBrowser = true;
          context = await browser.newContext(contextOptions);
        }
      }

      // Track pages by pageId and maintain mapping
      const pageMap = reuseBrowserSession && existingPersistentSession
        ? existingPersistentSession.pageMap
        : new Map<string, Page>();
      persistentPageMap = pageMap;
      const pageToId = new Map<Page, string>();
      pageMap.forEach((mappedPage, mappedId) => {
        if (!mappedPage.isClosed()) pageToId.set(mappedPage, mappedId);
      });
      let autoTabId = 1;

      const currentPages = context.pages().filter(existingPage => !existingPage.isClosed());
      const initialPage = persistentPage && !persistentPage.isClosed()
        ? persistentPage
        : currentPages[0] || await context.newPage();
      initialPage.setDefaultTimeout(12000);
      let page: Page = initialPage;
      persistentPage = page;

      const firstStep = steps[0] || {};
      const primaryPageId = String(firstStep.pageId || (firstStep.tabId !== undefined && firstStep.tabId !== null ? `tab-${firstStep.tabId}` : 'tab-1'));
      pageMap.set(primaryPageId, initialPage);
      pageToId.set(initialPage, primaryPageId);

      const redirectLog: string[] = [];
      const pageStatus = new WeakMap<Page, number>();
      const setupPageListeners = (p: Page) => {
        const listener = (response: PlaywrightResponse) => {
          const status = response.status();
          try {
            if (response.request().isNavigationRequest() && response.frame() === p.mainFrame()) pageStatus.set(p, status);
          } catch { /* The page is not ready yet. */ }
          if (status >= 300 && status < 400) {
            const loc = response.headers()['location'];
            if (loc) {
              redirectLog.push(`${response.url()} ➔ ${loc}`);
              console.log(`[Playback Engine] Redirect: ${response.url()} -> ${loc}`);
            }
          }
        };
        p.on('response', listener);
        playbackResponseListeners.push({ page: p, listener });
      };
      setupPageListeners(initialPage);

      playbackPageListener = (newPage) => {
        setupPageListeners(newPage);
        if (!pageToId.has(newPage)) {
          const unmappedStep = steps.find(s => {
            const sid = s.pageId ? String(s.pageId) : (s.tabId !== undefined && s.tabId !== null ? `tab-${s.tabId}` : null);
            return sid && !pageMap.has(sid);
          });
          const assignedId = unmappedStep
            ? String(unmappedStep.pageId || `tab-${unmappedStep.tabId}`)
            : `tab-${++autoTabId}`;
          pageMap.set(assignedId, newPage);
          pageToId.set(newPage, assignedId);
          console.log(`[Playback Engine] Context opened new tab mapped to pageId "${assignedId}", url: ${newPage.url()}`);
        }
      };
      context.on('page', playbackPageListener);

      const results: any[] = [];

      const resolveFullStepUrl = (rawStepUrl?: string, base: string = ''): string | null => {
        if (!rawStepUrl || typeof rawStepUrl !== 'string') return null;
        let clean = unwrapProxyUrl(rawStepUrl).trim();
        if (!clean || clean === 'about:blank' || clean === 'Page' || clean === 'MainPage' || clean === 'TargetPage' || clean === 'undefined' || clean === 'null') return null;
        if (/^https?:\/\//i.test(clean)) return sanitizeUrl(clean);
        if (clean.startsWith('/')) {
          try {
            const originBase = base || initialUrl || appUrl || 'https://localhost:3000';
            const origin = new URL(originBase.startsWith('http') ? originBase : `https://${originBase}`).origin;
            return new URL(clean, origin).toString();
          } catch (e) {}
        }
        if (clean.includes('.') && !clean.includes(' ') && !clean.includes('\n') && !clean.includes('>') && !clean.includes('[')) {
          return sanitizeUrl(clean);
        }
        return null;
      };

      const resolveCandidateNavUrl = (stepObj: any, fallbackBase: string): string | null => {
        if (!stepObj) return null;
        const candidates = [
          stepObj.url,
          stepObj.value,
          stepObj.locator?.primary?.type === 'url' ? stepObj.locator?.primary?.value : '',
          stepObj.selector
        ];

        for (let candidate of candidates) {
          if (!candidate || typeof candidate !== 'string') continue;
          let unwrapped = unwrapProxyUrl(candidate.trim());
          if (!unwrapped || unwrapped === 'about:blank' || unwrapped === 'Page' || unwrapped === 'MainPage' || unwrapped === 'TargetPage' || unwrapped === 'undefined' || unwrapped === 'null') {
            continue;
          }
          if (/^https?:\/\//i.test(unwrapped)) {
            return sanitizeUrl(unwrapped);
          }
          if (unwrapped.startsWith('/')) {
            try {
              const base = fallbackBase || initialUrl || appUrl || 'https://localhost:3000';
              const origin = new URL(base.startsWith('http') ? base : `https://${base}`).origin;
              return new URL(unwrapped, origin).toString();
            } catch (e) {}
          }
          if (unwrapped.includes('.') && !unwrapped.includes(' ') && !unwrapped.includes('\n') && !unwrapped.includes('>') && !unwrapped.includes('[')) {
            return sanitizeUrl(unwrapped);
          }
        }
        return null;
      };

      const rawInitial = startStepIndex > 0
        ? initialUrl
        : initialUrl || appUrl || steps[0]?.url || steps[0]?.value;
      const unwrappedInitial = unwrapProxyUrl(rawInitial);
      const requestedInitialUrl = (startStepIndex > 0 ? null : resolveCandidateNavUrl(steps[0] || {}, unwrappedInitial))
        || resolveFullStepUrl(unwrappedInitial || rawInitial)
        || sanitizeUrl(unwrappedInitial || rawInitial);
      if (!requestedInitialUrl || !/^https?:\/\//i.test(requestedInitialUrl)) {
        throw new Error('Playback requires a valid recorded live target URL; no fallback target will be used.');
      }
      let currentUrl = requestedInitialUrl;

      const safeNavigatePage = async (targetNav: string, targetPage: Page = page, allowNotFound = false) => {
        if (!targetNav) return targetPage.url() || currentUrl;
        if (isMobileAppTarget(targetNav)) throw new Error('Web playback cannot substitute a mobile mock target.');
        
        let cleanNav = unwrapProxyUrl(targetNav).trim();
        if (!cleanNav || cleanNav === 'Page' || cleanNav === 'MainPage' || cleanNav === 'TargetPage' || cleanNav === 'about:blank') {
          return targetPage.url() || currentUrl;
        }

        if (cleanNav.startsWith('/')) {
          try {
            const base = targetPage.url() || currentUrl || requestedInitialUrl;
            const origin = new URL(base.startsWith('http') ? base : `https://${base}`).origin;
            cleanNav = new URL(cleanNav, origin).toString();
          } catch (e) {
            cleanNav = sanitizeUrl(cleanNav);
          }
        } else {
          cleanNav = sanitizeUrl(cleanNav);
        }

        const currentPUrl = targetPage.url() || '';
        if (currentPUrl === cleanNav) {
          await targetPage.waitForLoadState('domcontentloaded', { timeout: 8000 }).catch(() => {});
          await ensurePageFullyReady(targetPage, 4000);
          return currentPUrl;
        }

        console.log(`[Playback Engine] Navigating to URL: ${cleanNav} (waiting for complete page load)...`);
        const response = await targetPage.goto(cleanNav, { waitUntil: 'domcontentloaded', timeout: 30000 });
        // goto already waited for the DOM. ensurePageFullyReady waits for the
        // load event and a capped network-quiet wait (pages that keep polling
        // never go idle); every step then waits for its own element.
        await ensurePageFullyReady(targetPage, 15000, { afterNavigation: true });

        if (response && !response.ok() && !(allowNotFound && response.status() === 404)) {
          const landedUrl = targetPage.url() || '';
          const renderedAnyway = response.status() === 404 && isRenderedDespite404(
            404,
            urlsMatchOriginAndPath(landedUrl, cleanNav),
            await targetPage.title().catch(() => ''),
            await targetPage.evaluate(() => document.body?.innerText || '').catch(() => '')
          );
          if (!renderedAnyway) {
            throw new Error(httpErrorMessage(response.status(), response.statusText(), cleanNav));
          }
          console.log(`[Playback Engine] ${cleanNav} answered HTTP 404 but the app rendered the page; continuing.`);
        }

        const finalPUrl = targetPage.url() || cleanNav;
        if (finalPUrl.includes('chrome-error')) {
          throw new Error(`Target navigation failed and produced ${finalPUrl}.`);
        }

        // Strict validation: assert final URL origin and pathname match expected targetNav (Requirement 4)
        if (urlsMatchOriginAndPath(finalPUrl, cleanNav) || isSameSiteLogin(finalPUrl, cleanNav)) {
          console.log(`[Playback Engine] Page is fully loaded and completely ready: ${finalPUrl}`);
          return finalPUrl;
        }
        if (isLoginUrl(finalPUrl)) throw new Error(loginRequiredMessage(finalPUrl, cleanNav));
        try {
          const targetUrlObj = new URL(cleanNav);
          const finalUrlObj = new URL(finalPUrl);

          if (targetUrlObj.origin !== finalUrlObj.origin) {
            throw new Error(`Navigation redirect mismatch: expected origin "${targetUrlObj.origin}" but landed on "${finalUrlObj.origin}"`);
          }

          const normalizePath = (p: string) => p.replace(/\/+$/, '') || '/';
          const targetPath = normalizePath(targetUrlObj.pathname);
          const finalPath = normalizePath(finalUrlObj.pathname);

          if (targetPath !== finalPath) {
            throw new Error(`Navigation pathname mismatch: expected "${targetPath}" but landed on "${finalPath}"`);
          }
        } catch (urlCheckErr: any) {
          if (urlCheckErr.message.includes('Navigation redirect mismatch') || urlCheckErr.message.includes('Navigation pathname mismatch')) {
            throw urlCheckErr;
          }
          throw new Error(`Navigation URL validation failed: ${urlCheckErr?.message || 'Invalid target or landing URL.'}`);
        }

        console.log(`[Playback Engine] Page is fully loaded and completely ready: ${finalPUrl}`);
        return finalPUrl;
      };

      // Only pre-navigate if the flow does not already have an explicit initial navigate step
      const hasInitialNavigateStep = startStepIndex === 0 && steps.length > 0 && steps[0]?.action === 'navigate';
      if (!hasInitialNavigateStep) {
        try {
          // The first data row already reached this page by clicking. Some web apps
          // answer 404 to its direct address and still show the page.
          currentUrl = await safeNavigatePage(currentUrl, initialPage, startStepIndex > 0);
        } catch (initNavErr: any) {
          console.error(`[Playback Engine] Initial navigation to "${currentUrl}" failed:`, initNavErr);
          const failErr = initNavErr?.message || `Failed to navigate to initial URL: ${currentUrl}`;
          const failedStepIndex = Math.min(startStepIndex, steps.length - 1);
          const failedStep = steps[failedStepIndex];
          for (let j = 0; j < failedStepIndex; j++) {
            const completedLoginStep = {
              stepId: steps[j]?.id || `step-${j}`,
              stepIndex: j,
              action: steps[j]?.action,
              status: 'passed',
              duration: 0,
              resultingUrl: initialPage.url() || currentUrl,
              pageTitle: '',
              screenshot: '',
              redirectChain: []
            };
            results.push(completedLoginStep);
            sendEvent('step_result', { result: completedLoginStep });
          }
          const failResult = {
            stepId: failedStep?.id || 'step-init',
            stepIndex: failedStepIndex,
            action: failedStep?.action || 'navigate',
            status: 'failed',
            duration: 0,
            error: failErr,
            resultingUrl: initialPage.url() || currentUrl,
            pageTitle: '',
            screenshot: getFallbackScreenshotSvg(failedStep?.action || 'navigate', currentUrl),
            redirectChain: []
          };
          results.push(failResult);
          sendEvent('step_result', { result: failResult });

          // Mark remaining steps as skipped
          for (let j = failedStepIndex + 1; j < steps.length; j++) {
            const skippedStep = steps[j];
            const skippedRes = {
              stepId: skippedStep.id,
              stepIndex: j,
              action: skippedStep.action,
              status: 'skipped',
              duration: 0,
              error: `Not executed — initial navigation failed: ${failErr}`,
              resultingUrl: currentUrl,
              pageTitle: '',
              screenshot: '',
              redirectChain: []
            };
            results.push(skippedRes);
            sendEvent('step_result', { result: skippedRes });
          }

          // Return immediately with failed state
          const failedCount = 1;
          const skippedCount = steps.length - failedStepIndex - 1;
          const passedCount = failedStepIndex;
          if (isStreaming) {
            sendEvent('done', {
              success: false,
              status: 'FAILED',
              passedCount,
              failedCount,
              skippedCount,
              count: results.length,
              failedAtStep: failedStepIndex + 1,
              failedStepName: failedStep?.elementName || failedStep?.action,
              error: failErr
            });
            res.end();
          } else {
            res.json({
              success: false,
              status: 'FAILED',
              passedCount,
              failedCount,
              skippedCount,
              failedAtStep: failedStepIndex + 1,
              failedStepName: failedStep?.elementName || failedStep?.action,
              error: failErr,
              results
            });
          }
          return;
        }
      }

      // Notify client immediately that target page and browser session are ready
      sendEvent('session_ready', {
        initialUrl: page.url() || currentUrl,
        pageTitle: await page.title().catch(() => '')
      });
      if (repeatFromStepIndex === steps.length) {
        sendEvent('repeat_boundary', { stepIndex: repeatFromStepIndex, url: page.url() || currentUrl });
      }

      let manualOtpSkipThrough = -1;
      const otpSteps = findOtpSteps(steps);
      let urlBeforeLastInteraction = '';
      for (let i = 0; i < steps.length; i++) {
        const step = steps[i];
        if (i === repeatFromStepIndex) {
          sendEvent('repeat_boundary', { stepIndex: i, url: page.url() || currentUrl });
        }
        if (i < startStepIndex) {
          const previouslyCompletedStep = {
            stepId: step.id,
            stepIndex: i,
            action: step.action,
            status: 'passed',
            duration: 0,
            resultingUrl: page.url() || currentUrl,
            pageTitle: await page.title().catch(() => ''),
            screenshot: '',
            redirectChain: []
          };
          results.push(previouslyCompletedStep);
          sendEvent('step_result', { result: previouslyCompletedStep });
          continue;
        }
        const stepOtpLabel = `${step.locator?.primary?.value || ''} ${step.elementName || ''} ${step.placeholder || ''} ${step.selector || ''}`;
        const stepLooksLikeOtp = otpSteps.has(i);
        const stepActionName = String(step.action || '').toLowerCase();
        const isOtpDigitStep = stepLooksLikeOtp;
        const isOtpWaitStep = ['assertion', 'wait'].includes(stepActionName);
        const isOtpSubmitStep = ['click', 'submit', 'press'].includes(stepActionName) && /verify|submit|continue|confirm/i.test(stepOtpLabel);
        if (i <= manualOtpSkipThrough && (isOtpDigitStep || isOtpWaitStep || isOtpSubmitStep)) {
          const satisfiedOtpStep = {
            stepId: step.id, stepIndex: i, action: step.action, status: 'passed', duration: 0,
            error: 'Satisfied by tester-entered OTP.', resultingUrl: page.url() || currentUrl,
            pageTitle: await page.title().catch(() => ''), screenshot: '', redirectChain: []
          };
          results.push(satisfiedOtpStep);
          sendEvent('step_result', { result: satisfiedOtpStep });
          continue;
        }
        if (step.skipped) {
          const skippedRes = {
            stepId: step.id,
            stepIndex: i,
            action: step.action,
            status: 'skipped',
            duration: 0,
            resultingUrl: page.url() || currentUrl,
            pageTitle: await page.title().catch(() => ''),
            screenshot: '',
            redirectChain: []
          };
          results.push(skippedRes);
          sendEvent('step_result', { result: skippedRes });
          continue;
        }

        const stepStartTime = Date.now();
        let stepPassed = true;
        let stepError = '';
        let stepInteractRes: any = null;
        let manualOtpStepFilled = false;
        let navTracker: NavigationTracker | null = null;

        try {
          const action = step.action;
          const selector = step.locator?.primary?.value || step.selector;
          const value = step.value;
          const elementName = step.elementName || '';

          // 1. Resolve the target page by recorded pageId (via context.pages()) rather than falling back to whatever page/tab is currently active
          const stepPageId = step.pageId !== undefined && step.pageId !== null
            ? String(step.pageId)
            : (step.tabId !== undefined && step.tabId !== null ? `tab-${step.tabId}` : null);

          let targetPage: Page;
          const allContextPages = context.pages();

          if (stepPageId) {
            let mappedPage = pageMap.get(stepPageId);
            if (!mappedPage || mappedPage.isClosed() || !allContextPages.includes(mappedPage)) {
              // Check if any open context page matches step expected URL before failing
              const targetExpUrl = step.expectedUrl || step.url || step.pageUrl;
              if (targetExpUrl) {
                const matched = allContextPages.find(p => !p.isClosed() && urlsMatchOriginAndPath(p.url(), targetExpUrl));
                if (matched) {
                  mappedPage = matched;
                  pageMap.set(stepPageId, matched);
                  pageToId.set(matched, stepPageId);
                }
              }
            }
            if (!mappedPage || mappedPage.isClosed() || !allContextPages.includes(mappedPage)) {
              const errMsg = `Target page with pageId "${stepPageId}" was not found or has been closed; refusing to silently retarget active tab.`;
              console.error(`[Playback Engine] ${errMsg}`);
              stepPassed = false;
              stepError = errMsg;
              const failResult = {
                stepId: step.id,
                stepIndex: i,
                action: step.action,
                status: 'failed',
                duration: Date.now() - stepStartTime,
                error: errMsg,
                resultingUrl: currentUrl,
                pageTitle: '',
                screenshot: '',
                redirectChain: []
              };
              results.push(failResult);
              sendEvent('step_result', { result: failResult });

              // Mark subsequent steps as skipped (Requirement 7)
              for (let j = i + 1; j < steps.length; j++) {
                const skippedStep = steps[j];
                const skippedRes = {
                  stepId: skippedStep.id,
                  stepIndex: j,
                  action: skippedStep.action,
                  status: 'skipped',
                  duration: 0,
                  error: `Not executed — playback halted at step ${i + 1} (${step.elementName || step.action}): ${errMsg}`,
                  resultingUrl: currentUrl,
                  pageTitle: '',
                  screenshot: '',
                  redirectChain: []
                };
                results.push(skippedRes);
                sendEvent('step_result', { result: skippedRes });
              }
              break; // Halt execution immediately
            }
            targetPage = mappedPage;
          } else {
            const fallback = pageMap.get(primaryPageId) || allContextPages[0];
            if (!fallback || fallback.isClosed()) {
              const errMsg = `Target page for step ${i + 1} is closed.`;
              stepPassed = false;
              stepError = errMsg;
              const failResult = {
                stepId: step.id,
                stepIndex: i,
                action: step.action,
                status: 'failed',
                duration: Date.now() - stepStartTime,
                error: errMsg,
                resultingUrl: currentUrl,
                pageTitle: '',
                screenshot: '',
                redirectChain: []
              };
              results.push(failResult);
              sendEvent('step_result', { result: failResult });

              for (let j = i + 1; j < steps.length; j++) {
                const skippedStep = steps[j];
                const skippedRes = {
                  stepId: skippedStep.id,
                  stepIndex: j,
                  action: skippedStep.action,
                  status: 'skipped',
                  duration: 0,
                  error: `Not executed — playback halted at step ${i + 1}: ${errMsg}`,
                  resultingUrl: currentUrl,
                  pageTitle: '',
                  screenshot: '',
                  redirectChain: []
                };
                results.push(skippedRes);
                sendEvent('step_result', { result: skippedRes });
              }
              break;
            }
            targetPage = fallback;
          }

          page = targetPage;
          persistentPage = page;
          const urlBeforeAction = targetPage.url();

          // OTP checkpoints are driven by recorded step metadata, so navigation
          // to /totp is allowed to finish before playback pauses at an OTP field.
          if (stepLooksLikeOtp && action !== 'navigate' && playbackSessionId) {
            const otpTimeoutMs = Math.max(30000, Math.min(600000, Number(req.body?.otpTimeoutMs) || 300000));
            let otpAttempt = 0;
            let otpAccepted = false;
            while (!otpAccepted) {
              otpAttempt++;
              const otpScreenshot = await targetPage.screenshot({ type: 'jpeg', quality: 55, fullPage: false, timeout: 2500 })
                .then(buf => `data:image/jpeg;base64,${buf.toString('base64')}`).catch(() => '');
              const otpSelector = 'input[autocomplete="one-time-code"], input[aria-label*="otp" i], input[placeholder*="otp" i], input[name*="otp" i], input[id*="otp" i], input[maxlength="1"], input[inputmode="numeric"], input[data-automatiqa-otp]';
              const otpInputs = targetPage.locator(otpSelector);
              const accessibleOtpInputs = targetPage.getByRole('textbox', { name: /otp|totp|verification code|one-time-code/i });
              let otp: string;
              const queuedOtp = queuedPlaybackOtps.get(playbackSessionId);
              if (queuedOtp !== undefined) {
                otp = queuedOtp;
                queuedPlaybackOtps.delete(playbackSessionId);
              } else {
                let resolveOtp!: (code: string) => void;
                const otpPromise = new Promise<string>(resolve => { resolveOtp = resolve; });
                playbackOtpWaiters.set(playbackSessionId, resolveOtp);
                sendEvent('otp_required', { sessionId: playbackSessionId, stepIndex: i, attempt: otpAttempt, timeoutMs: otpTimeoutMs, screenshot: otpScreenshot, mode: manualOtpInBrowser ? 'live_browser' : 'popup' });
                let timeoutId: ReturnType<typeof setTimeout>;
                const timeoutPromise = new Promise<never>((_, reject) => {
                  timeoutId = setTimeout(() => reject(new Error(`Timed out waiting for manual OTP entry (${Math.round(otpTimeoutMs / 60000)} minutes).`)), otpTimeoutMs);
                });
                const visibleOtpFieldsRemain = async () => {
                  const selectorFieldsVisible = await otpInputs.evaluateAll((els: Element[]) => els.some(el => {
                    const input = el as HTMLInputElement;
                    const style = window.getComputedStyle(input);
                    return !input.disabled && style.display !== 'none' && style.visibility !== 'hidden' && input.getClientRects().length > 0;
                  })).catch(() => false);
                  if (selectorFieldsVisible) return true;
                  return await accessibleOtpInputs.evaluateAll((els: Element[]) => els.some(el => {
                    const input = el as HTMLInputElement;
                    const style = window.getComputedStyle(input);
                    return !input.disabled && style.display !== 'none' && style.visibility !== 'hidden' && input.getClientRects().length > 0;
                  })).catch(() => false);
                };
                let stopAutoResume = false;
                const autoResumeAfterLiveOtp = async (): Promise<string> => {
                  const waitStartedAt = Date.now();
                  let sawOtpField = false;
                  let otpClearedAt: number | null = null;
                  while (!stopAutoResume && Date.now() - waitStartedAt < otpTimeoutMs) {
                    const hasVisibleOtpField = await visibleOtpFieldsRemain();
                    if (hasVisibleOtpField) {
                      sawOtpField = true;
                      otpClearedAt = null;
                    }
                    const currentOtpUrl = targetPage.url();
                    const leftOtpPage = currentOtpUrl !== urlBeforeAction && !/\/(?:totp|otp|mfa|verify)(?:[/?#]|$)/i.test(currentOtpUrl);
                    if (!hasVisibleOtpField && (sawOtpField || leftOtpPage)) {
                      if (otpClearedAt === null) otpClearedAt = Date.now();
                      if (Date.now() - otpClearedAt >= 1000) return '\u0000CONTINUE';
                    } else {
                      otpClearedAt = null;
                    }
                    await targetPage.waitForTimeout(300);
                  }
                  if (stopAutoResume) return '\u0000CANCEL';
                  throw new Error(`Timed out waiting for OTP verification to complete (${Math.round(otpTimeoutMs / 60000)} minutes).`);
                };
                const otpWaiters: Array<Promise<string>> = [otpPromise, timeoutPromise];
                if (manualOtpInBrowser) otpWaiters.push(autoResumeAfterLiveOtp());
                try { otp = await Promise.race(otpWaiters); }
                finally {
                  stopAutoResume = true;
                  clearTimeout(timeoutId!);
                  playbackOtpWaiters.delete(playbackSessionId);
                }
              }
              if (otp === '\u0000CANCEL') throw new Error('Playback stopped while waiting for OTP.');

              const candidateCount = await otpInputs.count().catch(() => 0);
              const visibleIndexes = candidateCount > 0 ? await otpInputs.evaluateAll((els: Element[]) => els.map((el, index) => {
                const input = el as HTMLInputElement;
                const style = window.getComputedStyle(input);
                return !input.disabled && style.display !== 'none' && style.visibility !== 'hidden' && input.getClientRects().length > 0 ? index : -1;
              }).filter(index => index >= 0)) : [];
              const accessibleCount = await accessibleOtpInputs.count().catch(() => 0);
              const visibleAccessibleIndexes = accessibleCount > 0
                ? await accessibleOtpInputs.evaluateAll((els: Element[]) => els.map((el, index) => {
                    const input = el as HTMLInputElement;
                    const style = window.getComputedStyle(input);
                    return !input.disabled && style.display !== 'none' && style.visibility !== 'hidden' && input.getClientRects().length > 0 ? index : -1;
                  }).filter(index => index >= 0)).catch(() => [])
                : [];
              if (manualOtpInBrowser) {
                if (otp !== '\u0000CONTINUE') throw new Error('Expected live-browser OTP confirmation.');
                if (visibleIndexes.length > 0 || visibleAccessibleIndexes.length > 0) {
                  // Keep the same browser session paused until the user has
                  // submitted the OTP and the verification inputs disappear.
                  manualOtpStepFilled = false;
                  continue;
                }
                let lastOtpStep = i;
                for (let nextIndex = i + 1; nextIndex < steps.length; nextIndex++) {
                  const nextStep = steps[nextIndex];
                  const nextLabel = `${nextStep.locator?.primary?.value || ''} ${nextStep.elementName || ''} ${nextStep.placeholder || ''}`;
                  const nextAction = String(nextStep.action || '').toLowerCase();
                  if (otpSteps.has(nextIndex)) {
                    lastOtpStep = nextIndex;
                    continue;
                  }
                  if (['assertion', 'wait'].includes(nextAction)) {
                    lastOtpStep = nextIndex;
                    continue;
                  }
                  if (['click', 'submit', 'press'].includes(nextAction) && /verify|submit|continue|confirm/i.test(nextLabel)) {
                    lastOtpStep = nextIndex;
                    break;
                  }
                  break;
                }
                manualOtpSkipThrough = Math.max(manualOtpSkipThrough, lastOtpStep);
                const nextRecordedStep = steps.slice(lastOtpStep + 1).find((candidate: any) => !candidate.skipped);
                const nextAction = String(nextRecordedStep?.action || '').toLowerCase();
                const expectedNextUrl = nextAction === 'navigate'
                  ? ''
                  : nextRecordedStep?.expectedUrl || nextRecordedStep?.pageUrl || nextRecordedStep?.url;
                if (expectedNextUrl && /^https?:\/\//i.test(expectedNextUrl) && !urlsMatchOriginAndPath(targetPage.url(), expectedNextUrl)) {
                  await targetPage.waitForURL(url => urlsMatchOriginAndPath(url.toString(), expectedNextUrl), { timeout: 10000 }).catch(() => {});
                }
                await targetPage.waitForLoadState('domcontentloaded', { timeout: 5000 }).catch(() => {});
                manualOtpStepFilled = true;
                otpAccepted = true;
                break;
              }
              if (otp === '\u0000CONTINUE') throw new Error('Live-browser OTP confirmation was submitted for popup entry mode.');
              // OTP boxes without any name: the smallest area holding exactly one box per digit.
              const digitBoxCount = await targetPage.evaluate((length) => {
                const boxes = Array.from(document.querySelectorAll('input')).filter(input =>
                  ['text', 'tel', 'number', 'password'].includes(input.type) && !input.disabled && input.getClientRects().length > 0);
                document.querySelectorAll('[data-automatiqa-otp]').forEach(input => input.removeAttribute('data-automatiqa-otp'));
                for (const box of boxes) {
                  let area: Element | null = box.parentElement;
                  while (area && boxes.filter(input => area!.contains(input)).length < length) area = area.parentElement;
                  const group = area ? boxes.filter(input => area!.contains(input)) : [];
                  if (group.length === length && group.every(input => input.getBoundingClientRect().width < 120)) {
                    group.forEach(input => input.setAttribute('data-automatiqa-otp', ''));
                    return length;
                  }
                }
                return 0;
              }, otp.length).catch(() => 0);
              if (digitBoxCount === otp.length) {
                const digitBoxes = targetPage.locator('input[data-automatiqa-otp]');
                for (let digit = 0; digit < otp.length; digit++) await digitBoxes.nth(digit).fill(otp[digit]);
              } else if (visibleIndexes.length >= otp.length && otp.length > 1) {
                for (let digit = 0; digit < otp.length; digit++) await otpInputs.nth(visibleIndexes[digit]).fill(otp[digit]);
              } else if (visibleAccessibleIndexes.length >= otp.length && otp.length > 1) {
                for (let digit = 0; digit < otp.length; digit++) await accessibleOtpInputs.nth(visibleAccessibleIndexes[digit]).fill(otp[digit]);
              } else if (visibleIndexes.length > 0) {
                await otpInputs.nth(visibleIndexes[0]).fill(otp);
              } else if (visibleAccessibleIndexes.length > 0) {
                await accessibleOtpInputs.nth(visibleAccessibleIndexes[0]).fill(otp);
              } else {
                const fillResult = await findAndInteractElement(targetPage, step, 'fill', otp);
                if (!fillResult.success) throw new Error(`OTP step detected, but no OTP input could be filled: ${fillResult.error || 'input not found'}`);
              }

              let lastOtpStep = i;
              for (let nextIndex = i + 1; nextIndex < steps.length; nextIndex++) {
                const nextStep = steps[nextIndex];
                const nextLabel = `${nextStep.locator?.primary?.value || ''} ${nextStep.elementName || ''} ${nextStep.placeholder || ''}`;
                const nextAction = String(nextStep.action || '').toLowerCase();
                if (otpSteps.has(nextIndex)) {
                  lastOtpStep = nextIndex;
                  continue;
                }
                if (['assertion', 'wait'].includes(nextAction)) {
                  lastOtpStep = nextIndex;
                  continue;
                }
                if (['click', 'submit', 'press'].includes(nextAction) && /verify|submit|continue|confirm/i.test(nextLabel)) {
                  lastOtpStep = nextIndex;
                  break;
                }
                break;
              }
              manualOtpSkipThrough = Math.max(manualOtpSkipThrough, lastOtpStep);
              manualOtpStepFilled = true;

              const verifyButton = targetPage.getByRole('button', { name: /verify and proceed|verify|submit|continue|confirm/i }).first();
              if (await verifyButton.isVisible().catch(() => false) && await verifyButton.isEnabled().catch(() => false)) {
                await verifyButton.click({ timeout: 5000 });
                await Promise.race([
                  targetPage.waitForURL(url => url.toString() !== urlBeforeAction, { timeout: 8000 }).catch(() => {}),
                  targetPage.waitForTimeout(1500)
                ]);
              } else if (visibleIndexes.length > 0) {
                await otpInputs.nth(visibleIndexes[0]).press('Enter').catch(() => {});
              }
              await targetPage.waitForLoadState('domcontentloaded', { timeout: 5000 }).catch(() => {});
              // Give the website time to check the code before asking for it again.
              await otpInputs.filter({ visible: true }).first().waitFor({ state: 'hidden', timeout: 8000 }).catch(() => {});
              const remainingOtpFields = await otpInputs.evaluateAll((els: Element[]) => els.some(el => {
                const input = el as HTMLInputElement;
                const style = window.getComputedStyle(input);
                return !input.disabled && style.display !== 'none' && style.visibility !== 'hidden' && input.getClientRects().length > 0;
              })).catch(() => false);
              const remainingAccessibleOtpFields = await accessibleOtpInputs.evaluateAll((els: Element[]) => els.some(el => {
                const input = el as HTMLInputElement;
                const style = window.getComputedStyle(input);
                return !input.disabled && style.display !== 'none' && style.visibility !== 'hidden' && input.getClientRects().length > 0;
              })).catch(() => false);
              if (!remainingOtpFields && !remainingAccessibleOtpFields) otpAccepted = true;
              else manualOtpStepFilled = false;
            }
            if (otpAccepted) sendEvent('otp_resumed', { stepIndex: i, mode: manualOtpInBrowser ? 'live_browser' : 'popup' });
          }

          console.log(`[Playback Engine] Step ${i + 1}/${steps.length}: [${action.toUpperCase()}] Selector: "${selector}" Value: ${value ? "[hidden]" : "none"} PageId: "${stepPageId || 'default'}" Current URL: "${urlBeforeAction}"`);

          if (action !== 'navigate') urlBeforeLastInteraction = urlBeforeAction;

          // 2. Explicit Tab Actions
          if (action === 'open_tab') {
            const tabNav = step.url || step.value || 'about:blank';
            let openedPage = allContextPages.find(p => !pageToId.has(p) || (pageToId.get(p) === stepPageId && p !== initialPage));
            if (!openedPage) {
              openedPage = await context.newPage();
              setupPageListeners(openedPage);
              const assigned = stepPageId || `tab-${++autoTabId}`;
              pageMap.set(assigned, openedPage);
              pageToId.set(openedPage, assigned);
            }
            if (tabNav && tabNav !== 'about:blank') {
              await safeNavigatePage(tabNav, openedPage);
            }
            page = openedPage;
            persistentPage = page;
            currentUrl = openedPage.url() || tabNav;

            const passedResult = {
              stepId: step.id,
              stepIndex: i,
              action: step.action,
              status: 'passed',
              duration: Date.now() - stepStartTime,
              resultingUrl: currentUrl,
              pageTitle: await openedPage.title().catch(() => ''),
              screenshot: '',
              redirectChain: []
            };
            results.push(passedResult);
            sendEvent('step_result', { result: passedResult });
            continue;
          } else if (action === 'close_tab') {
            await targetPage.close().catch(() => {});
            if (stepPageId) pageMap.delete(stepPageId);
            const remaining = context.pages().filter(p => !p.isClosed());
            if (remaining.length > 0) {
              page = remaining[0];
              persistentPage = page;
            }
            const passedResult = {
              stepId: step.id,
              stepIndex: i,
              action: step.action,
              status: 'passed',
              duration: Date.now() - stepStartTime,
              resultingUrl: page?.url() || currentUrl,
              pageTitle: '',
              screenshot: '',
              redirectChain: []
            };
            results.push(passedResult);
            sendEvent('step_result', { result: passedResult });
            continue;
          } else if (action === 'switch_tab') {
            await targetPage.bringToFront().catch(() => {});
            page = targetPage;
            persistentPage = page;
            currentUrl = targetPage.url();
            const passedResult = {
              stepId: step.id,
              stepIndex: i,
              action: step.action,
              status: 'passed',
              duration: Date.now() - stepStartTime,
              resultingUrl: currentUrl,
              pageTitle: await targetPage.title().catch(() => ''),
              screenshot: '',
              redirectChain: []
            };
            results.push(passedResult);
            sendEvent('step_result', { result: passedResult });
            continue;
          }

          // 3. Before executing any interaction step, assert that page.url() matches expectedUrl (origin + path)
          // REQUIREMENT 3: No auto-healing navigation. If current URL does not match expected, fail fast!
          const stepExpectedUrl = step.expectedUrl || step.url || step.pageUrl;
          if (stepExpectedUrl && /^https?:\/\//i.test(stepExpectedUrl) && action !== 'navigate') {
            const currentActualUrl = targetPage.url();
            const isMatch = urlsMatchOriginAndPath(currentActualUrl, stepExpectedUrl);

            if (!isMatch) {
              console.log(`[Playback Engine] URL mismatch before step ${i + 1}: Expected <${stepExpectedUrl}> but active page is <${currentActualUrl}>. Checking other tabs and waiting for navigation...`);

              // Check if another context tab has the target URL
              const otherMatch = allContextPages.find(p => !p.isClosed() && urlsMatchOriginAndPath(p.url(), stepExpectedUrl));
              if (otherMatch) {
                console.log(`[Playback Engine] Step ${i + 1}: Switching to matching context page <${otherMatch.url()}>`);
                targetPage = otherMatch;
                page = otherMatch;
                persistentPage = page;
                if (stepPageId) pageMap.set(stepPageId, otherMatch);
              } else {
                try {
                  await targetPage.waitForURL((u) => urlsMatchOriginAndPath(u.toString(), stepExpectedUrl), { timeout: 5000 });
                } catch (wErr) {}
              }

              const finalActualUrl = targetPage.url();
              if (!urlsMatchOriginAndPath(finalActualUrl, stepExpectedUrl)) {
                const mismatchError = `URL mismatch: expected <${stepExpectedUrl}>, on <${finalActualUrl}>`;
                console.error(`[Playback Engine] Step ${i + 1} failed fast: ${mismatchError} — refusing to auto-navigate or attempt selector on the wrong page.`);
                stepPassed = false;
                stepError = mismatchError;

                const failResult = {
                  stepId: step.id,
                  stepIndex: i,
                  action: step.action,
                  status: 'failed',
                  duration: Date.now() - stepStartTime,
                  error: mismatchError,
                  resultingUrl: finalActualUrl,
                  pageTitle: await targetPage.title().catch(() => ''),
                  screenshot: '',
                  redirectChain: redirectLog.slice(-2)
                };
                results.push(failResult);
                sendEvent('step_result', { result: failResult });

                // Mark all subsequent steps as skipped (Requirement 7)
                for (let j = i + 1; j < steps.length; j++) {
                  const skippedStep = steps[j];
                  const skippedRes = {
                    stepId: skippedStep.id,
                    stepIndex: j,
                    action: skippedStep.action,
                    status: 'skipped',
                    duration: 0,
                    error: `Not executed — playback halted at step ${i + 1} due to URL mismatch: ${mismatchError}`,
                    resultingUrl: finalActualUrl,
                    pageTitle: '',
                    screenshot: '',
                    redirectChain: []
                  };
                  results.push(skippedRes);
                  sendEvent('step_result', { result: skippedRes });
                }
                break; // HALT IMMEDIATELY
              }
            }
          }

          // Ensure target page is completely ready and fully loaded before performing step
          await ensurePageFullyReady(targetPage, 10000);

          if (!manualOtpStepFilled && ['click', 'dblclick', 'submit', 'press'].includes(String(action))) {
            navTracker = trackMainFrameNavigation(targetPage);
          }

          if (manualOtpStepFilled) {
            stepPassed = true;
          } else if (action === 'navigate') {
            const rawTargetNav = step.url || step.value || (step.locator?.primary?.type === 'url' ? step.locator?.primary?.value : '');
            const targetNav = rawTargetNav ? (resolveCandidateNavUrl(step, currentUrl) || resolveFullStepUrl(rawTargetNav, currentUrl) || sanitizeUrl(rawTargetNav)) : null;
            if (!targetNav) {
              stepPassed = false;
              stepError = `Navigate action failed: no valid target URL provided for step ${i + 1}.`;
            } else {
              try {
                // The previous click normally opens this page itself, sometimes in a new
                // tab. Opening it again would lose a login in progress.
                const recordedPage = targetPage;
                const isOpenIn = (candidate: Page) => {
                  if (candidate.isClosed()) return false;
                  const openUrl = candidate.url();
                  if (isSameSiteLogin(openUrl, targetNav)) return true;
                  return urlsMatchOriginAndPath(openUrl, targetNav) &&
                    (openUrl === targetNav || candidate !== recordedPage || openUrl !== urlBeforeLastInteraction);
                };
                const findOpenPage = () => isOpenIn(recordedPage)
                  ? recordedPage
                  : stepPageId ? undefined : context!.pages().find(isOpenIn);
                let openPage: Page | undefined;
                if (i > startStepIndex && ['click', 'dblclick', 'submit', 'press'].includes(String(steps[i - 1]?.action))) {
                  for (let waited = 0; waited <= 5000 && !(openPage = findOpenPage()); waited += 250) await recordedPage.waitForTimeout(250);
                }
                if (openPage) {
                  if (openPage !== recordedPage) {
                    targetPage = openPage;
                    page = openPage;
                    persistentPage = openPage;
                    pageMap.set(primaryPageId, openPage);
                  }
                  await ensurePageFullyReady(targetPage, 10000);
                  const openStatus = pageStatus.get(targetPage);
                  if (openStatus === 403 || openStatus === 429) throw new Error(httpErrorMessage(openStatus, '', targetNav));
                  currentUrl = targetPage.url();
                } else {
                  currentUrl = await safeNavigatePage(targetNav, targetPage);
                }
                // The website chose another of its login pages: later login steps
                // must not expect the recorded address.
                if (isSameSiteLogin(currentUrl, targetNav) && !urlsMatchOriginAndPath(currentUrl, targetNav)) {
                  for (const laterStep of steps.slice(i + 1)) {
                    if (laterStep.action === 'navigate') continue;
                    for (const field of ['expectedUrl', 'url', 'pageUrl']) {
                      if (isSameSiteLogin(String(laterStep[field] || ''), targetNav)) delete laterStep[field];
                    }
                  }
                }
                // The navigation above already waited for the page to be ready.
                await targetPage.waitForLoadState('domcontentloaded', { timeout: 8000 }).catch(() => {});
              } catch (navErr: any) {
                stepPassed = false;
                stepError = navErr?.message || `Navigation to "${targetNav}" failed.`;
              }
            }
          } else if (['click', 'dblclick', 'fill', 'type', 'select', 'selectOption', 'check', 'uncheck', 'hover', 'focus', 'clear', 'scroll'].includes(action)) {
            let res = await findAndInteractElement(targetPage, step, action, value);

            stepInteractRes = res;
            if (!res.success) {
              stepPassed = false;
              stepError = res.error || `Element "${elementName || selector}" was not visible or clickable.`;
            }
          } else if (action === 'submit') {
            try {
              const formLoc = selector ? targetPage.locator(selector) : targetPage.locator('form');
              const formCount = await formLoc.count().catch(() => 0);
              if (formCount === 0) {
                stepPassed = false;
                stepError = `Submit action failed: form element "${selector || 'form'}" not found.`;
              } else {
                // Strict-mode disabled: act on the first match when several resolve.
                if (formCount > 1) {
                  console.warn(`[Playback Engine] Submit target "${selector || 'form'}" resolved to ${formCount} elements; acting on the first match.`);
                }
                await formLoc.first().evaluate((el: any) => {
                  if (typeof el.requestSubmit === 'function') el.requestSubmit();
                  else el.submit();
                }, { timeout: 5000 });
                // The page the form opens is waited for after the step (settleAfterInteraction).
              }
            } catch (submitErr: any) {
              stepPassed = false;
              stepError = `Submit action failed: ${submitErr?.message || 'submission error'}`;
            }
          } else if (action === 'press') {
            try {
              if (!value) {
                stepPassed = false;
                stepError = `Press action failed: no key specified in step value.`;
              } else {
                if (selector) {
                  const targetLoc = targetPage.locator(selector);
                  const locCount = await targetLoc.count().catch(() => 0);
                  if (locCount === 0) {
                    stepPassed = false;
                    stepError = `Press action failed: target element "${selector}" not found.`;
                  } else {
                    // Strict-mode disabled: act on the first match when several resolve.
                    if (locCount > 1) {
                      console.warn(`[Playback Engine] Press target "${selector}" resolved to ${locCount} elements; acting on the first match.`);
                    }
                    await targetLoc.first().press(value, { timeout: 3000 });
                  }
                } else {
                  await targetPage.keyboard.press(value);
                }
              }
            } catch (pressErr: any) {
              stepPassed = false;
              stepError = `Press action failed: ${pressErr?.message || 'key press error'}`;
            }
          } else if (action === 'wait') {
            try {
              const waitMs = parseInt(value || '1000', 10);
              if (isNaN(waitMs) || waitMs < 0) {
                stepPassed = false;
                stepError = `Wait action failed: invalid wait duration "${value}".`;
              } else {
                await targetPage.waitForTimeout(Math.min(waitMs, 10000));
              }
            } catch (waitErr: any) {
              stepPassed = false;
              stepError = `Wait action failed: ${waitErr?.message || 'wait error'}`;
            }
          } else if (action === 'assertion') {
            try {
              const assertionType = step.assertionType || 'visible';
              const expectedValueRequired = ['text', 'class', 'url'].includes(assertionType);
              if (expectedValueRequired && !value) {
                stepPassed = false;
                stepError = `Assertion failed: provide an expected value for the ${assertionType} assertion.`;
              } else {
                const assertionTimeout = Math.max(1000, Math.min(60000, Number(step.timeout) || 5000));
                if (assertionType === 'url') {
                  await targetPage.waitForURL(value, { timeout: assertionTimeout });
                } else {
                const structured = step.structuredLocator || step.locator?.structuredLocator || step.locator?.primary?.structuredLocator;
                const primary = step.locator?.primary;
                const locatorName = String(structured?.name || step.elementName || value).trim();
                let assertionLocator: any;

                if (structured) {
                  const structuredValue = String(structured.value || primary?.value || '').trim();
                  switch (structured.strategy) {
                    case 'role': assertionLocator = targetPage.getByRole(structured.role || 'button', { name: locatorName, exact: structured.exact !== false }); break;
                    case 'text': assertionLocator = targetPage.getByText(locatorName, { exact: structured.exact !== false }); break;
                    case 'label': assertionLocator = targetPage.getByLabel(locatorName, { exact: structured.exact !== false }); break;
                    case 'placeholder': assertionLocator = targetPage.getByPlaceholder(locatorName, { exact: structured.exact !== false }); break;
                    case 'alt': assertionLocator = targetPage.getByAltText(locatorName, { exact: structured.exact !== false }); break;
                    case 'title': assertionLocator = targetPage.getByTitle(locatorName, { exact: structured.exact !== false }); break;
                    case 'testid': assertionLocator = targetPage.getByTestId(locatorName || structuredValue); break;
                    case 'id': assertionLocator = targetPage.locator(`#${structuredValue.replace(/^#/, '')}`); break;
                    case 'name': assertionLocator = targetPage.locator(`[name="${structuredValue.replace(/"/g, '\\"')}"]`); break;
                    case 'href': assertionLocator = targetPage.locator(`a[href="${structuredValue.replace(/"/g, '\\"')}"]`); break;
                    case 'xpath': assertionLocator = targetPage.locator(`xpath=${structuredValue}`); break;
                    case 'scope': {
                      const scope = targetPage.locator(String(structured.scope || 'body'));
                      if (structured.childStrategy === 'role') assertionLocator = scope.getByRole(structured.role || 'button', { name: locatorName, exact: structured.exact !== false });
                      else if (structured.childStrategy === 'text') assertionLocator = scope.getByText(locatorName, { exact: structured.exact !== false });
                      else assertionLocator = scope.locator(String(structured.childValue || structuredValue));
                      break;
                    }
                    default: assertionLocator = targetPage.locator(structuredValue || 'body');
                  }
                } else if (primary?.type === 'role') {
                  const [roleValue, ...nameParts] = String(primary.value || '').split('=');
                  const role = roleValue.match(/^(button|link|textbox|checkbox|radio|combobox|option|heading|tab|menuitem)\b/i)?.[1] || 'button';
                  assertionLocator = targetPage.getByRole(role as any, { name: nameParts.join('=') || locatorName, exact: true });
                } else if (primary?.type === 'text' || primary?.type === 'accessibility-id' || primary?.type === 'content-desc') {
                  assertionLocator = targetPage.getByText(String(primary.value || value), { exact: true });
                } else if (primary?.type === 'placeholder') {
                  assertionLocator = targetPage.getByPlaceholder(String(primary.value || locatorName), { exact: true });
                } else if (primary?.type === 'data-testid') {
                  assertionLocator = targetPage.getByTestId(String(primary.value || locatorName));
                } else if (primary?.type === 'id') {
                  assertionLocator = targetPage.locator(`#${String(primary.value || '').replace(/^#/, '')}`);
                } else if (primary?.type === 'name') {
                  assertionLocator = targetPage.locator(`[name="${String(primary.value || '').replace(/"/g, '\\"')}"]`);
                } else if (primary?.type === 'xpath') {
                  assertionLocator = targetPage.locator(`xpath=${String(primary.value || '')}`);
                } else if (primary?.value) {
                  assertionLocator = targetPage.locator(String(primary.value));
                } else {
                  assertionLocator = targetPage.getByText(locatorName, { exact: true });
                }

                const matchCount = await assertionLocator.count().catch(() => 0);
                if (assertionType === 'visible' || assertionType === 'hidden') {
                  if (assertionType === 'hidden' && matchCount === 0) {
                    // An absent element satisfies a negative visibility assertion.
                  } else {
                    await assertionLocator.first().waitFor({
                      state: assertionType === 'hidden' ? 'hidden' : 'visible',
                      timeout: assertionTimeout
                    });
                  }
                } else if (assertionType === 'text' || assertionType === 'class') {
                  const expected = String(value).replace(/\s+/g, ' ').trim();
                  const deadline = Date.now() + assertionTimeout;
                  let matched = false;
                  while (Date.now() <= deadline && !matched) {
                    const currentCount = await assertionLocator.count().catch(() => 0);
                    if (currentCount > 0) {
                      const actual = assertionType === 'text'
                        ? await assertionLocator.first().innerText().catch(() => '')
                        : await assertionLocator.first().getAttribute('class').catch(() => '');
                      if (assertionType === 'text') {
                        matched = String(actual).replace(/\s+/g, ' ').trim() === expected;
                      } else {
                        matched = String(actual || '').split(/\s+/).includes(expected);
                      }
                    }
                    if (!matched) await targetPage.waitForTimeout(100);
                  }
                  if (!matched) {
                    throw new Error(assertionType === 'text'
                      ? `Expected text "${value}" was not found on the target element.`
                      : `Expected CSS class "${value}" was not present on the target element.`);
                  }
                } else {
                  throw new Error(`Unsupported assertion type "${assertionType}".`);
                }
                }
              }
            } catch (assertErr: any) {
              stepPassed = false;
              stepError = `Assertion error: ${assertErr?.message || 'assertion failed'}`;
            }
          }

          // A recorded interaction may open a new page: wait for it only when it
          // does (before, every click waited up to ~8 s even when nothing loaded).
          if (navTracker) {
            if (stepPassed) await settleAfterInteraction(targetPage, navTracker, urlBeforeAction);
            else navTracker.stop();
          }
        } catch (stepException: any) {
          stepPassed = false;
          stepError = stepException.message || 'Step execution error.';
        } finally {
          navTracker?.stop();
        }

        const resultingUrl = page.url() || currentUrl;
        currentUrl = resultingUrl;
        const pageTitle = await page.title().catch(() => '');

        let screenshotBase64 = '';
        try {
          const shotBuf = await page.screenshot({ type: 'jpeg', quality: 50, fullPage: false, timeout: 1500, animations: 'disabled' });
          screenshotBase64 = `data:image/jpeg;base64,${shotBuf.toString('base64')}`;
        } catch (shotErr) {
          console.warn("[Playback Engine] Screenshot capture warning:", shotErr);
          if (step.screenshot) {
            screenshotBase64 = step.screenshot;
          } else {
            screenshotBase64 = getFallbackScreenshotSvg(step.action, currentUrl);
          }
        }

        const resultItem = {
          stepId: step.id,
          stepIndex: i,
          action: step.action,
          status: stepPassed ? 'passed' : 'failed',
          duration: Date.now() - stepStartTime,
          error: stepError,
          resultingUrl: resultingUrl || step.url || currentUrl,
          pageTitle,
          screenshot: screenshotBase64,
          redirectChain: redirectLog.slice(-2),
          coordinates: stepInteractRes?.coordinates || (typeof step.x === 'number' && typeof step.y === 'number' ? { x: step.x, y: step.y } : null),
          targetBox: stepInteractRes?.targetBox || step.targetBox || null
        };

        results.push(resultItem);
        sendEvent('step_result', { result: resultItem });

        if (!stepPassed) {
          console.log(`[Playback Engine] Halting playback at step ${i + 1}/${steps.length} due to failure: ${stepError}`);
          
          // Mark all subsequent steps as 'skipped' (Requirement 7)
          for (let j = i + 1; j < steps.length; j++) {
            const skippedStep = steps[j];
            const skippedRes = {
              stepId: skippedStep.id,
              stepIndex: j,
              action: skippedStep.action,
              status: 'skipped',
              duration: 0,
              error: `Not executed — playback halted at step ${i + 1} (${step.elementName || step.locator?.primary?.value || step.action}): ${stepError}`,
              resultingUrl: resultingUrl || currentUrl,
              pageTitle: '',
              screenshot: '',
              redirectChain: []
            };
            results.push(skippedRes);
            sendEvent('step_result', { result: skippedRes });
          }
          break; // Stop execution immediately!
        }
      }

      const passedCount = results.filter(r => r.status === 'passed').length;
      const failedCount = results.filter(r => r.status === 'failed').length;
      const skippedCount = results.filter(r => r.status === 'skipped').length;
      const flowStatus = failedCount === 0 ? "PASSED" : "FAILED";
      const failingStepResult = results.find(r => r.status === 'failed');

      options.onFinished?.({
        slackConfig,
        projectName,
        url: currentUrl,
        totalSteps: steps.length,
        passedCount,
        skippedCount,
        failedStep: failingStepResult ? failingStepResult.stepIndex + 1 : null,
        error: failingStepResult?.error || null
      });

      console.log(`[Playback Engine] Playback finished. Status: ${flowStatus}. Passed: ${passedCount}, Failed: ${failedCount}, Skipped: ${skippedCount}, Total: ${steps.length}`);

      if (isStreaming) {
        sendEvent('done', {
          success: failedCount === 0,
          status: flowStatus,
          passedCount,
          failedCount,
          skippedCount,
          count: results.length,
          finalUrl: currentUrl,
          failedAtStep: failingStepResult ? failingStepResult.stepIndex + 1 : null,
          failedStepName: failingStepResult ? (steps[failingStepResult.stepIndex]?.elementName || steps[failingStepResult.stepIndex]?.locator?.primary?.value || steps[failingStepResult.stepIndex]?.action) : null,
          error: failingStepResult?.error || null
        });
        res.end();
      } else {
        res.json({
          success: failedCount === 0,
          status: flowStatus,
          passedCount,
          failedCount,
          skippedCount,
          failedAtStep: failingStepResult ? failingStepResult.stepIndex + 1 : null,
          failedStepName: failingStepResult ? (steps[failingStepResult.stepIndex]?.elementName || steps[failingStepResult.stepIndex]?.locator?.primary?.value || steps[failingStepResult.stepIndex]?.action) : null,
          error: failingStepResult?.error || null,
          results
        });
      }
    } catch (playbackError: any) {
      retainSessionAfterRequest = false;
      console.error("[Playback Engine] Execution exception:", playbackError);
      if (isStreaming) {
        sendEvent('error', { error: playbackError.message || "Playback engine encountered a server error." });
        res.end();
      } else {
        res.status(500).json({ 
          success: false, 
          error: playbackError.message || "Playback engine encountered a server error." 
        });
      }
    } finally {
      if (context && playbackPageListener) context.off('page', playbackPageListener);
      playbackResponseListeners.forEach(({ page: listenedPage, listener }) => {
        listenedPage.off('response', listener);
      });

      if (playbackSessionId) {
        activePlaybackSessions.delete(playbackSessionId);
        queuedPlaybackOtps.delete(playbackSessionId);
        playbackOtpWaiters.delete(playbackSessionId);
        const closeRequested = playbackSessionCloseRequests.delete(playbackSessionId);
        let sessionRetained = false;
        if (
          retainSessionAfterRequest &&
          !closeRequested &&
          browser &&
          context &&
          persistentPage &&
          browser.isConnected()
        ) {
          persistentPageMap?.forEach((mappedPage, mappedId) => {
            if (mappedPage.isClosed()) persistentPageMap?.delete(mappedId);
          });
          const retainedSession: PersistentPlaybackSession = {
            browser,
            context,
            page: persistentPage,
            pageMap: persistentPageMap || new Map<string, Page>(),
            ownsBrowser
          };
          persistentPlaybackSessions.set(playbackSessionId, retainedSession);
          retainedSession.idleTimer = setTimeout(() => {
            if (persistentPlaybackSessions.get(playbackSessionId) === retainedSession) {
              void closePersistentPlaybackSession(playbackSessionId);
            }
          }, 10 * 60 * 1000);
          sessionRetained = true;
          console.log(`[Playback Engine] Retained browser session for next data row: ${playbackSessionId}`);
        }

        if (!sessionRetained) await closePersistentPlaybackSession(playbackSessionId);
      }
      if (browser && (!playbackSessionId || !persistentPlaybackSessions.has(playbackSessionId))) {
        // The shared browser stays running for the next playback; this run's pages go.
        if (ownsBrowser) await browser.close().catch(() => {});
        else await context?.close().catch(() => {});
      }
    }
  });
}
