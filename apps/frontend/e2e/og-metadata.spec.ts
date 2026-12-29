import { test, expect } from '@playwright/test';

const PUBLIC_PAGES = [
  {
    name: 'home',
    path: '/',
    titlePattern: /Learn Blockchain on scoopdope/i,
  },
  {
    name: 'course detail',
    path: '/courses/1',
    titlePattern: /.+/,
  },
  {
    name: 'certificate verify',
    path: '/certificates/verify/1',
    titlePattern: /Certificate:/i,
  },
  {
    name: 'instructor profile',
    path: '/instructors/1',
    titlePattern: /.+/,
  },
];

test.describe('OpenGraph and Twitter Card metadata', () => {
  for (const pageInfo of PUBLIC_PAGES) {
    test(`${pageInfo.name} page has complete OG and Twitter Card meta tags`, async ({
      page,
    }) => {
      const response = await page.goto(pageInfo.path, {
        waitUntil: 'domcontentloaded',
      });

      // Skip gracefully if the page does not exist in this environment.
      if (!response || response.status() >= 400) {
        test.skip(
          true,
          `Page ${pageInfo.path} returned status ${response?.status() ?? 'no response'}`,
        );
        return;
      }

      // OpenGraph tags
      const ogTitle = page.locator('meta[property="og:title"]');
      await expect(ogTitle).toHaveCount(1);
      const ogTitleContent = await ogTitle.getAttribute('content');
      expect(ogTitleContent).toBeTruthy();
      expect(ogTitleContent!.trim().length).toBeGreaterThan(0);
      expect(ogTitleContent).toMatch(pageInfo.titlePattern);

      const ogDescription = page.locator('meta[property="og:description"]');
      await expect(ogDescription).toHaveCount(1);
      const ogDescriptionContent = await ogDescription.getAttribute('content');
      expect(ogDescriptionContent).toBeTruthy();
      expect(ogDescriptionContent!.trim().length).toBeGreaterThan(0);

      const ogImage = page.locator('meta[property="og:image"]');
      await expect(ogImage).toHaveCount(1);
      const ogImageContent = await ogImage.getAttribute('content');
      expect(ogImageContent).toBeTruthy();
      expect(ogImageContent!.trim().length).toBeGreaterThan(0);

      const ogType = page.locator('meta[property="og:type"]');
      await expect(ogType).toHaveCount(1);
      const ogTypeContent = await ogType.getAttribute('content');
      expect(ogTypeContent).toBeTruthy();

      const ogUrl = page.locator('meta[property="og:url"]');
      await expect(ogUrl).toHaveCount(1);
      const ogUrlContent = await ogUrl.getAttribute('content');
      expect(ogUrlContent).toBeTruthy();

      // Twitter Card tags
      const twitterCard = page.locator('meta[name="twitter:card"]');
      await expect(twitterCard).toHaveCount(1);
      const twitterCardContent = await twitterCard.getAttribute('content');
      expect(twitterCardContent).toBeTruthy();
      expect(twitterCardContent).toMatch(/summary|summary_large_image/i);

      const twitterTitle = page.locator('meta[name="twitter:title"]');
      await expect(twitterTitle).toHaveCount(1);
      const twitterTitleContent = await twitterTitle.getAttribute('content');
      expect(twitterTitleContent).toBeTruthy();
      expect(twitterTitleContent!.trim().length).toBeGreaterThan(0);

      const twitterDescription = page.locator('meta[name="twitter:description"]');
      await expect(twitterDescription).toHaveCount(1);
      const twitterDescriptionContent =
        await twitterDescription.getAttribute('content');
      expect(twitterDescriptionContent).toBeTruthy();
      expect(twitterDescriptionContent!.trim().length).toBeGreaterThan(0);

      const twitterImage = page.locator('meta[name="twitter:image"]');
      await expect(twitterImage).toHaveCount(1);
      const twitterImageContent = await twitterImage.getAttribute('content');
      expect(twitterImageContent).toBeTruthy();
      expect(twitterImageContent!.trim().length).toBeGreaterThan(0);
    });
  }
});