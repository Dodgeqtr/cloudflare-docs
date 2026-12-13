import puppeteer from "puppeteer";
import core from "@actions/core";

const navigationTimeout = 30000; // Bound individual external navigation so scheduled jobs cannot hang for hours.
const maxDocs = Math.max(1, Math.min(Number(process.env.MAX_CRAWL_DOC_PAGES) || 120, 500));

function arrayToHTMLList(array) {
	let html = "<ul>";

	for (let i = 0; i < array.length; i++) {
		html += "<li>" + array[i] + "</li>";
	}

	html += "</ul>";

	return html;
}

async function checkLinks() {
	const browser = await puppeteer.launch({
		headless: "new",
	});
	const page = await browser.newPage();

	const sitemapUrl = "https://developers.cloudflare.com/sitemap.xml";
	await page.goto(sitemapUrl, { timeout: navigationTimeout });

	const sitemapLinks = await page.$$eval("url loc", (elements) =>
		elements.map((el) => el.textContent),
	);

	const visitedLinks = new Set();
	const stride = Math.max(1, Math.ceil(sitemapLinks.length / maxDocs));
	const sampledDocuments = sitemapLinks.filter((_, index) => index % stride === 0).slice(0, maxDocs);
	console.log(`Auditing a deterministic sample of ${sampledDocuments.length} / ${sitemapLinks.length} documentation pages`);
	const brokenLinks = [];

	for (const link of sampledDocuments) {
		if (!link) {
			continue; // Skip if the link is empty
		}

		await page.goto(link, {
			waitUntil: "domcontentloaded",
			timeout: navigationTimeout,
		});

		const pageLinks = await page.$$eval("a", (elements) =>
			elements.map((el) => el.href),
		);

		for (const pageLink of pageLinks) {
			if (!pageLink || visitedLinks.has(pageLink)) {
				continue; // Skip if the pageLink is empty or has already been visited
			}

			if (
				(() => { try {
					const url = new URL(pageLink, "https://developers.cloudflare.com");
					return url.hostname === "developers.cloudflare.com" && url.pathname.startsWith("/api/operations/");
				} catch { return false; } })()
			) {
				console.log(`Evaluating link: ${pageLink}`);
				const linkResponse = await page.goto(pageLink, {
					waitUntil: "networkidle0",
					timeout: navigationTimeout,
				});
				visitedLinks.add(pageLink);

				const statusCode = await page.evaluate(() => {
					return {
						url: window.location.href,
					};
				});
				if (statusCode.url === "https://developers.cloudflare.com/api/" || (linkResponse && linkResponse.status() >= 400)) {
					brokenLinks.push(pageLink);
				}
			}
		}
	}

	await browser.close();
	console.log("Broken links:");
	console.log(brokenLinks);
	if (brokenLinks.length > 0) {
		core.setOutput("brokenLinks", arrayToHTMLList(brokenLinks));
	}
	process.exit(0);
}

checkLinks().catch((error) => {
	console.error(error);
	process.exit(1);
});
