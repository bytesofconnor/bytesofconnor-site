import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';

const THIRD_PARTY =
	/cal\.com|googleapis|gstatic|cloudfront|webfont|google-analytics|doubleclick|fonts\.google/i;

function collectPageFaults(page) {
	const errors = [];

	page.on('console', (msg) => {
		if (msg.type() !== 'error') return;
		const text = msg.text();
		const url = msg.location()?.url || '';
		if (THIRD_PARTY.test(text) || THIRD_PARTY.test(url)) return;
		errors.push(text);
	});

	page.on('pageerror', (error) => {
		const text = String(error?.message || error);
		const stack = String(error?.stack || '');
		if (THIRD_PARTY.test(text) || THIRD_PARTY.test(stack)) return;
		errors.push(text);
	});

	return errors;
}

function publishedPost() {
	const payload = JSON.parse(readFileSync('data/blog.json', 'utf8'));
	const posts = Array.isArray(payload.posts) ? payload.posts : [];
	if (!posts.length) {
		throw new Error('data/blog.json has no published posts; run npm run build');
	}
	return posts[0];
}

test('home page renders and lists a post', async ({ page }) => {
	const errors = collectPageFaults(page);
	const response = await page.goto('/', { waitUntil: 'domcontentloaded' });

	expect(response, 'expected a response for /').toBeTruthy();
	expect(response.status(), '/ HTTP status').toBe(200);
	await expect(page.getByRole('heading', { name: /Connor Barrett/i })).toBeVisible();
	await expect(page.getByRole('heading', { name: 'Blog.' })).toBeVisible();

	const post = publishedPost();
	await expect(page.locator('#blog-feed .blog-item').first()).toBeVisible();
	await expect(page.locator('#blog-feed .blog-item-title').first()).toHaveText(post.title);

	const homeHtml = readFileSync('index.html', 'utf8');
	expect(homeHtml).toContain(post.title);
	expect(homeHtml).toContain(`blog/${encodeURIComponent(post.slug)}/`);
	expect(homeHtml).not.toContain('New posts coming soon.');

	expect(errors, `console errors on /:\n${errors.join('\n')}`).toEqual([]);
});

test('home feed updates when data/blog.json loads', async ({ page }) => {
	const post = publishedPost();
	const title = `${post.title} live`;
	await page.route('**/data/blog.json', async (route) => {
		const response = await route.fetch();
		const payload = await response.json();
		payload.posts[0].title = title;
		await route.fulfill({
			status: 200,
			contentType: 'application/json',
			body: JSON.stringify(payload),
		});
	});
	const seen = page.waitForResponse((response) => response.url().includes('data/blog.json'));
	await page.goto('/', { waitUntil: 'domcontentloaded' });
	await seen;
	await page.evaluate(() => SiteBlog.renderList(document.getElementById('blog-feed')));
	await expect(page.locator('#blog-feed .blog-item-title').first()).toHaveText(title);
});

test('home feed keeps built posts when the list request fails', async ({ page }) => {
	const post = publishedPost();
	await page.route('**/data/blog.json', (route) => route.abort());
	const failed = page.waitForEvent('requestfailed', {
		predicate: (request) => request.url().includes('data/blog.json'),
	});
	await page.goto('/', { waitUntil: 'domcontentloaded' });
	await failed;
	await page.evaluate(() => SiteBlog.renderList(document.getElementById('blog-feed')));
	await expect(page.locator('#blog-feed .blog-item-title').first()).toHaveText(post.title);
	await expect(page.getByText('New posts coming soon.')).toHaveCount(0);
});

test('home feed keeps built posts when the list is empty', async ({ page }) => {
	const post = publishedPost();
	await page.route('**/data/blog.json', (route) =>
		route.fulfill({
			status: 200,
			contentType: 'application/json',
			body: '{"posts":[]}',
		})
	);
	const seen = page.waitForResponse((response) => response.url().includes('data/blog.json'));
	await page.goto('/', { waitUntil: 'domcontentloaded' });
	await seen;
	await page.evaluate(() => SiteBlog.renderList(document.getElementById('blog-feed')));
	await expect(page.locator('#blog-feed .blog-item-title').first()).toHaveText(post.title);
	await expect(page.getByText('New posts coming soon.')).toHaveCount(0);
});

test('blog post page renders', async ({ page }) => {
	const errors = collectPageFaults(page);
	const post = publishedPost();
	const path = `/blog/${post.slug}/`;
	const response = await page.goto(path, { waitUntil: 'domcontentloaded' });

	expect(response, `expected a response for ${path}`).toBeTruthy();
	expect(response.status(), `${path} HTTP status`).toBe(200);
	await expect(page.locator('.blog-post-title')).toHaveText(post.title);
	await expect(page.locator('.blog-prose')).not.toBeEmpty();

	expect(errors, `console errors on ${path}:\n${errors.join('\n')}`).toEqual([]);
});

test('projects area includes Minny Agents', async ({ page }, testInfo) => {
	const errors = collectPageFaults(page);
	await page.goto('/', { waitUntil: 'domcontentloaded' });

	const section = page.locator('#work-section');
	await section.scrollIntoViewIfNeeded();

	const card = section.locator('.project-item[data-project="minny"]');
	await expect(card.getByRole('heading', { name: 'Minny Agents' })).toBeVisible();
	await expect(card.getByRole('link', { name: 'Visit site →' })).toHaveAttribute(
		'href',
		'https://minnyagents.com'
	);

	const shot = await section.screenshot();
	await testInfo.attach(`projects-${testInfo.project.name}`, {
		body: shot,
		contentType: 'image/png',
	});
	const out = `test-results/projects-area-${testInfo.project.name}.png`;
	await section.screenshot({ path: out });

	expect(errors, `console errors on /#work-section:\n${errors.join('\n')}`).toEqual([]);
});

test('hero shows the current tagline', async ({ page }, testInfo) => {
	const errors = collectPageFaults(page);
	await page.goto('/', { waitUntil: 'domcontentloaded' });

	const hero = page.locator('#home-section');
	await expect(hero.locator('.hero-subtitle')).toHaveText(
		'Bringing fuzzy ideas into focus, one pixel at a time.'
	);

	const shot = await hero.screenshot();
	await testInfo.attach(`hero-${testInfo.project.name}`, {
		body: shot,
		contentType: 'image/png',
	});
	await hero.screenshot({ path: `test-results/hero-${testInfo.project.name}.png` });

	expect(errors, `console errors on /#home-section:\n${errors.join('\n')}`).toEqual([]);
});

test('homepage footer has subtle Signal and Biodiversity links', async ({ page }, testInfo) => {
	const errors = collectPageFaults(page);
	await page.goto('/', { waitUntil: 'domcontentloaded' });

	const footer = page.locator('.clean-footer');
	await footer.scrollIntoViewIfNeeded();
	await expect(footer.getByRole('link', { name: 'Signal' })).toHaveAttribute('href', 'signal/');
	await expect(footer.locator('.footer-sloth')).toHaveAttribute('href', 'biodiversity.html');
	await expect(page.locator('#signal-teaser')).toHaveCount(0);

	if (testInfo.project.name === 'mobile') {
		await page.getByRole('button', { name: 'Toggle Navigation Menu' }).click();
		await expect(page.locator('.nav-menu').getByRole('link', { name: 'Signal.' })).toBeVisible();
	}

	const overflow = await page.evaluate(
		() => document.documentElement.scrollWidth <= window.innerWidth + 1
	);
	expect(overflow, 'homepage should not scroll horizontally').toBe(true);

	expect(errors, `console errors on /:\n${errors.join('\n')}`).toEqual([]);
});

test('signal desktop timeline opens a citation and filters by theme', async ({ page }) => {
	const errors = collectPageFaults(page);
	await page.setViewportSize({ width: 1440, height: 900 });
	const response = await page.goto('/signal/', { waitUntil: 'domcontentloaded' });

	expect(response, 'expected a response for /signal/').toBeTruthy();
	expect(response.status(), '/signal/ HTTP status').toBe(200);
	await expect(page.getByRole('heading', { name: 'Signal.' })).toBeVisible();
	await expect(page.locator('#signal-meta')).toContainText('5 eras');
	await expect(page.locator('#signal-meta')).toContainText('94 receipts');
	await expect(page.locator('#signal-jump-latest')).toBeVisible();
	await expect(page.locator('.signal-era')).toHaveCount(5);
	await expect(page.locator('#signal-rail')).toBeVisible();
	await expect(page.locator('#signal-scrubber')).toBeVisible();
	await expect(page.locator('.signal-scrubber-thumb')).toBeVisible();
	await expect(page.locator('.signal-spine').first()).toBeVisible();
	await expect(page.locator('.signal-theme-pill')).toHaveCount(7);

	const cite = page.locator('.signal-cite').first();
	await cite.hover();
	await expect(page.locator('#signal-preview')).toBeVisible();
	await expect(page.locator('#signal-preview')).toContainText('@');

	await cite.click();
	await expect(page.locator('#signal-drawer')).toBeVisible();
	const xLink = page.locator('a.signal-drawer-x');
	await expect(xLink).toBeVisible();
	await expect(xLink).toHaveAttribute('href', /x\.com/);
	await expect(page).toHaveURL(/item=/);

	await page.locator('.signal-drawer-close').click();
	await expect(page.locator('#signal-drawer')).toBeHidden();

	const before = await page.locator('.signal-item, .signal-spine-item').count();
	await page.locator('.signal-momentum-bar[data-theme="business-impact"]').first().click();
	await expect(page.locator('#signal-momentum')).toHaveClass(/is-filtered/);
	await expect.poll(async () => page.locator('.signal-item, .signal-spine-item').count()).toBeLessThan(before);
	expect(await page.locator('.signal-item, .signal-spine-item').count()).toBeGreaterThan(0);

	await page.locator('.signal-theme-pill[data-theme="business-impact"]').click();
	await expect(page.locator('#signal-momentum')).not.toHaveClass(/is-filtered/);

	await page.keyboard.press('ArrowRight');
	await expect(page).toHaveURL(/#era-2/);

	await page.keyboard.press('/');
	await expect(page.locator('#signal-search')).toBeFocused();
	await page.keyboard.press('Escape');
	await page.locator('#signal-search').blur();
	await page.locator('.signal-cite').first().click();
	await expect(page.locator('#signal-drawer')).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(page.locator('#signal-drawer')).toBeHidden();

	expect(errors, `console errors on /signal/:\n${errors.join('\n')}`).toEqual([]);
});

test('signal deep links open era and receipt', async ({ page }) => {
	const errors = collectPageFaults(page);
	await page.setViewportSize({ width: 1440, height: 900 });
	await page.goto('/signal/?item=2108589088139886769#era-1', { waitUntil: 'domcontentloaded' });
	await expect(page.locator('#signal-drawer')).toBeVisible();
	await expect(page.locator('#signal-drawer-title')).toContainText('plannotator');
	await expect(page.locator('.signal-key-moment')).toBeVisible();
	await expect(page.locator('.signal-era[data-era-id="era-1"]')).toBeVisible();

	await page.goto('/signal/#era-3', { waitUntil: 'domcontentloaded' });
	await expect(page.locator('.signal-era[data-era-id="era-3"]')).toBeVisible();
	await expect(page.locator('.signal-momentum-era[data-era-id="era-3"]')).toHaveAttribute(
		'aria-current',
		'true'
	);

	expect(errors, `console errors on /signal/ deep links:\n${errors.join('\n')}`).toEqual([]);
});

test('signal mobile timeline has five eras and no horizontal overflow', async ({ page }) => {
	const errors = collectPageFaults(page);
	await page.setViewportSize({ width: 390, height: 844 });
	const response = await page.goto('/signal/', { waitUntil: 'domcontentloaded' });

	expect(response, 'expected a response for /signal/').toBeTruthy();
	expect(response.status(), '/signal/ HTTP status').toBe(200);
	await expect(page.getByRole('heading', { name: 'Signal.' })).toBeVisible();
	await expect(page.locator('.signal-era')).toHaveCount(5);
	await expect(page.locator('#signal-scrubber')).toBeHidden();
	await expect(page.locator('.signal-theme-pill')).toHaveCount(7);
	await expect(page.locator('.signal-theme-pill').first()).toBeVisible();

	const overflow = await page.evaluate(
		() => document.documentElement.scrollWidth <= window.innerWidth + 1
	);
	expect(overflow, 'mobile page should not scroll horizontally').toBe(true);

	await page.locator('.signal-era').nth(1).scrollIntoViewIfNeeded();
	await expect(page.locator('#signal-era-pill')).toBeVisible();
	await page.locator('.signal-era-pill-btn').click();
	await expect(page.locator('#signal-era-sheet')).toBeVisible();
	await page.locator('.signal-era-sheet-item[data-era-id="era-4"]').click();
	await expect(page.locator('#signal-era-sheet')).toBeHidden();
	await expect(page).toHaveURL(/#era-4/);

	const receipts = page.locator('.signal-receipts-toggle').first();
	await page.locator('.signal-era').first().scrollIntoViewIfNeeded();
	await expect(receipts).toBeVisible();
	await expect(receipts).toContainText('saved post');
	await receipts.click();
	const cite = page.locator('.signal-cite').first();
	await cite.click();
	await expect(page.locator('#signal-drawer')).toBeVisible();
	await expect(page.locator('.signal-sheet-handle').first()).toBeVisible();
	await expect(page.locator('a.signal-drawer-x')).toHaveAttribute('href', /x\.com/);
	await page.locator('.signal-drawer-next').click();
	await expect(page.locator('#signal-drawer')).toBeVisible();

	const overflowAfter = await page.evaluate(
		() => document.documentElement.scrollWidth <= window.innerWidth + 1
	);
	expect(overflowAfter, 'mobile page should not scroll horizontally after opening a receipt').toBe(
		true
	);

	expect(errors, `console errors on /signal/ mobile:\n${errors.join('\n')}`).toEqual([]);
});

async function assertThemePillsReadable(page, label) {
	await expect(page.locator('.signal-theme-pill')).toHaveCount(7);
	await page.evaluate(() => document.fonts && document.fonts.ready);

	const layout = await page.evaluate(() => {
		const pills = [...document.querySelectorAll('.signal-theme-pill')];
		const strip = document.querySelector('.signal-theme-pills');
		return {
			pageFits: document.documentElement.scrollWidth <= window.innerWidth + 1,
			stripClientWidth: strip ? strip.clientWidth : 0,
			stripScrollWidth: strip ? strip.scrollWidth : 0,
			pills: pills.map((pill) => {
				const rect = pill.getBoundingClientRect();
				return {
					label: pill.textContent.trim(),
					scrollWidth: pill.scrollWidth,
					clientWidth: pill.clientWidth,
					left: rect.left,
					right: rect.right,
				};
			}),
		};
	});

	expect(layout.pageFits, `${label}: page should not scroll horizontally`).toBe(true);
	expect(layout.pills.length, `${label}: expected seven theme pills`).toBe(7);

	for (const pill of layout.pills) {
		expect(
			pill.scrollWidth,
			`${label}: "${pill.label}" text should fit inside its button`
		).toBeLessThanOrEqual(pill.clientWidth + 1);
	}

	for (let i = 0; i < layout.pills.length - 1; i += 1) {
		expect(
			layout.pills[i].right,
			`${label}: "${layout.pills[i].label}" should not overlap "${layout.pills[i + 1].label}"`
		).toBeLessThanOrEqual(layout.pills[i + 1].left);
	}

	return layout;
}

test('signal theme pills keep full labels without overlap', async ({ page }) => {
	const errors = collectPageFaults(page);

	for (const viewport of [
		{ name: 'mobile', width: 390, height: 844 },
		{ name: 'desktop', width: 1440, height: 900 },
	]) {
		await page.setViewportSize({ width: viewport.width, height: viewport.height });
		const response = await page.goto('/signal/', { waitUntil: 'domcontentloaded' });
		expect(response, `expected a response for /signal/ on ${viewport.name}`).toBeTruthy();
		expect(response.status(), `/signal/ HTTP status on ${viewport.name}`).toBe(200);
		await expect(page.getByRole('heading', { name: 'Signal.' })).toBeVisible();

		const layout = await assertThemePillsReadable(page, viewport.name);

		if (viewport.name === 'mobile') {
			expect(
				layout.stripScrollWidth,
				'mobile theme strip should scroll horizontally'
			).toBeGreaterThan(layout.stripClientWidth);

			await page.locator('.signal-theme-pills').evaluate((strip) => {
				strip.scrollLeft = strip.scrollWidth;
			});
			await assertThemePillsReadable(page, 'mobile after scrolling the theme strip');
		}
	}

	expect(errors, `console errors on /signal/ theme pills:\n${errors.join('\n')}`).toEqual([]);
});
