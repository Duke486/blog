import { getImage } from "astro:assets";
import rss from "@astrojs/rss";
import { getSortedPosts } from "@utils/content-utils";
import {
	escapeXml,
	imageMimeType,
	resolvePostRelativePath,
	transformDirectives,
} from "@utils/rss-utils";
import { getDir, url } from "@utils/url-utils";
import type { APIContext, ImageMetadata } from "astro";
import MarkdownIt from "markdown-it";
import sanitizeHtml from "sanitize-html";
import { siteConfig } from "@/config";

const parser = new MarkdownIt();

// Every image that lives next to a post, keyed by path relative to this
// file (e.g. "../content/posts/HelloWorld/cover.jpeg"). This mirrors the
// dynamic-import workaround in src/components/misc/ImageWrapper.astro and
// lets us turn the relative paths authors write in Markdown
// ("assets/foo.png", "./assets/foo.png") into the optimized files Astro
// actually deploys under /_astro/.
const postImages = import.meta.glob<ImageMetadata>(
	"../content/posts/**/*.{png,jpg,jpeg,webp,gif,avif}",
	{ eager: true, import: "default" },
);

// Optimized (webp) root-relative src per glob key, shared across posts.
const optimizedImageSrc = new Map<string, Promise<string>>();

function optimizedSrc(globKey: string, image: ImageMetadata): Promise<string> {
	let cached = optimizedImageSrc.get(globKey);
	if (!cached) {
		cached = getImage({ src: image, format: "webp" }).then(
			(result) => result.src,
		);
		optimizedImageSrc.set(globKey, cached);
	}
	return cached;
}

function stripInvalidXmlChars(str: string): string {
	return str.replace(
		// biome-ignore lint/suspicious/noControlCharactersInRegex: https://www.w3.org/TR/xml/#charsets
		/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F-\x9F\uFDD0-\uFDEF\uFFFE\uFFFF]/g,
		"",
	);
}

interface ResolvedImage {
	url: string;
	type?: string;
}

/**
 * Turn a reference as written in a post (frontmatter `image`, Markdown
 * image, or link) into an absolute URL a feed reader can load.
 * External URLs pass through; root-relative paths resolve against the
 * site; paths relative to the post resolve to the deployed optimized
 * image when the file exists, and otherwise against the post's page URL.
 */
async function resolveReference(
	reference: string,
	postDir: string,
	postPageUrl: URL,
	site: URL,
): Promise<ResolvedImage> {
	const ref = reference.replace(/&amp;/g, "&").trim();
	if (/^(?:[a-z][a-z\d+.-]*:)?\/\//i.test(ref)) {
		const absolute = ref.startsWith("//") ? `https:${ref}` : ref;
		return { url: absolute, type: imageMimeType(absolute) };
	}
	if (/^(?:data:|mailto:|tel:|#)/i.test(ref)) {
		return { url: ref };
	}

	const suffixStart = ref.search(/[?#]/);
	const pathPart = suffixStart === -1 ? ref : ref.slice(0, suffixStart);
	const suffix = suffixStart === -1 ? "" : ref.slice(suffixStart);

	if (pathPart.startsWith("/")) {
		const absolute = new URL(pathPart, site).href + suffix;
		return { url: absolute, type: imageMimeType(absolute) };
	}

	let decoded = pathPart;
	try {
		decoded = decodeURIComponent(pathPart);
	} catch {
		// Leave malformed percent-escapes as written.
	}
	const globKey = `../content/posts/${resolvePostRelativePath(postDir, decoded)}`;
	const image = postImages[globKey];
	if (image) {
		const src = await optimizedSrc(globKey, image);
		return { url: new URL(src, site).href + suffix, type: "image/webp" };
	}

	console.warn(
		`[rss] Could not resolve "${reference}" relative to "${postDir}"; falling back to the post URL.`,
	);
	const absolute = new URL(pathPart, postPageUrl).href + suffix;
	return { url: absolute, type: imageMimeType(absolute) };
}

/** Rewrite every <img src> / <a href> in rendered HTML to absolute URLs. */
async function absolutizeHtmlUrls(
	html: string,
	postDir: string,
	postPageUrl: URL,
	site: URL,
): Promise<string> {
	const attributeRe = /(<(?:img|a)\b[^>]*?\s(?:src|href)=")([^"]*)(")/g;
	const matches = [...html.matchAll(attributeRe)];
	if (matches.length === 0) return html;

	let result = "";
	let cursor = 0;
	for (const match of matches) {
		const [full, prefix, value, quote] = match;
		const resolved = await resolveReference(value, postDir, postPageUrl, site);
		result += html.slice(cursor, match.index);
		result += prefix + escapeXml(resolved.url) + quote;
		cursor = (match.index ?? 0) + full.length;
	}
	result += html.slice(cursor);
	return result;
}

export async function GET(context: APIContext) {
	const blog = await getSortedPosts();
	const site = context.site ?? new URL("https://duke486.com/");
	const channelImageUrl = new URL("/favicon/favicon-light-128.png", site).href;
	const feedUrl = new URL("/rss.xml", site).href;

	const items = await Promise.all(
		blog.map(async (post) => {
			const postDir = getDir(post.id);
			const postPageUrl = new URL(url(`/posts/${post.slug}/`), site);
			const body =
				typeof post.body === "string" ? post.body : String(post.body || "");
			const markdown = transformDirectives(stripInvalidXmlChars(body));
			const rendered = await absolutizeHtmlUrls(
				parser.render(markdown),
				postDir,
				postPageUrl,
				site,
			);
			let content = sanitizeHtml(rendered, {
				allowedTags: sanitizeHtml.defaults.allowedTags.concat(["img"]),
			});

			// Cover image: expose it as media:thumbnail/media:content for
			// readers that look there, and lead the content with it for
			// readers that use the first image as the thumbnail. (No
			// <enclosure>: its required byte length is unknowable here
			// because the deployed file is an optimized webp variant.)
			let customData: string | undefined;
			if (post.data.image) {
				const cover = await resolveReference(
					post.data.image,
					postDir,
					postPageUrl,
					site,
				);
				const coverUrl = escapeXml(cover.url);
				customData =
					`<media:thumbnail url="${coverUrl}"/>` +
					`<media:content url="${coverUrl}" medium="image"${
						cover.type ? ` type="${cover.type}"` : ""
					}/>`;
				if (!content.includes(`src="${coverUrl}"`)) {
					content =
						`<p><img src="${coverUrl}" alt="${escapeXml(post.data.title)}" /></p>` +
						content;
				}
			}

			return {
				title: post.data.title,
				pubDate: post.data.published,
				description: post.data.description || "",
				link: url(`/posts/${post.slug}/`),
				categories: post.data.tags.length > 0 ? post.data.tags : undefined,
				content,
				customData,
			};
		}),
	);

	return rss({
		title: siteConfig.title,
		description: siteConfig.subtitle || "No description",
		site,
		items,
		xmlns: {
			atom: "http://www.w3.org/2005/Atom",
			media: "http://search.yahoo.com/mrss/",
		},
		customData: [
			`<language>${siteConfig.lang.replace("_", "-")}</language>`,
			`<lastBuildDate>${new Date().toUTCString()}</lastBuildDate>`,
			`<atom:link href="${escapeXml(feedUrl)}" rel="self" type="application/rss+xml"/>`,
			"<image>" +
				`<url>${escapeXml(channelImageUrl)}</url>` +
				`<title>${escapeXml(siteConfig.title)}</title>` +
				`<link>${escapeXml(site.href)}</link>` +
				"</image>",
		].join(""),
	});
}
