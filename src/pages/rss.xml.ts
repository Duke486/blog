import { getImage } from "astro:assets";
import rss from "@astrojs/rss";
import { defaultFavicons } from "@constants/icon";
import { getSortedPosts } from "@utils/content-utils";
import {
	escapeXml,
	imageMimeType,
	pickChannelFavicon,
	resolvePostRelativePath,
	transformDirectives,
} from "@utils/rss-utils";
import { getDir, url } from "@utils/url-utils";
import type { APIContext, ImageMetadata } from "astro";
import MarkdownIt from "markdown-it";
import sanitizeHtml from "sanitize-html";
import { siteConfig } from "@/config";

const parser = new MarkdownIt({ html: true });

// Every image that lives next to a post, keyed by path relative to this
// file (e.g. "../content/posts/HelloWorld/cover.jpeg"). This mirrors the
// dynamic-import workaround in src/components/misc/ImageWrapper.astro and
// lets us turn the relative paths authors write in Markdown
// ("assets/foo.png", "./assets/foo.png") into the optimized files Astro
// actually deploys under /_astro/.
const postImages = import.meta.glob<ImageMetadata>(
	"../content/posts/**/*.{png,jpg,jpeg,webp,gif,avif,svg,PNG,JPG,JPEG,WEBP,GIF,AVIF,SVG}",
	{ eager: true, import: "default" },
);

const postImagesByLowerPath = new Map<string, [string, ImageMetadata]>(
	Object.entries(postImages).map(([key, value]) => [
		key.toLowerCase(),
		[key, value],
	]),
);

interface ResolvedAsset {
	url: string;
	type?: string;
	width?: number;
	height?: number;
}

interface OptimizedAsset {
	src: string;
	type?: string;
	width?: number;
	height?: number;
}

// Optimized root-relative src per glob key, shared across posts.
const optimizedImageCache = new Map<string, Promise<OptimizedAsset>>();

function getOptimizedAsset(
	globKey: string,
	image: ImageMetadata,
): Promise<OptimizedAsset> {
	let cached = optimizedImageCache.get(globKey);
	if (!cached) {
		// Preserve animated GIFs and vector SVGs instead of flattening them to static webp.
		const preserveNativeFormat =
			image.format === "gif" || image.format === "svg";
		const options = preserveNativeFormat
			? { src: image }
			: { src: image, format: "webp" as const };
		cached = getImage(options).then((result) => ({
			src: result.src,
			type: preserveNativeFormat
				? imageMimeType(`.${image.format}`)
				: "image/webp",
			width: image.width,
			height: image.height,
		}));
		optimizedImageCache.set(globKey, cached);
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
): Promise<ResolvedAsset> {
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
		const absolute = new URL(url(pathPart), site).href + suffix;
		return { url: absolute, type: imageMimeType(absolute) };
	}

	let decoded = pathPart;
	try {
		decoded = decodeURIComponent(pathPart);
	} catch {
		// Leave malformed percent-escapes as written.
	}
	const globKey = `../content/posts/${resolvePostRelativePath(postDir, decoded)}`;
	const exactImage = postImages[globKey];
	const matchedEntry = exactImage
		? ([globKey, exactImage] as const)
		: postImagesByLowerPath.get(globKey.toLowerCase());

	if (matchedEntry) {
		const [matchedKey, image] = matchedEntry;
		const asset = await getOptimizedAsset(matchedKey, image);
		return {
			url: new URL(asset.src, site).href + suffix,
			type: asset.type,
			width: asset.width,
			height: asset.height,
		};
	}

	console.warn(
		`[rss] Could not resolve "${reference}" relative to "${postDir}"; falling back to the post URL.`,
	);
	const absolute = new URL(pathPart, postPageUrl).href + suffix;
	return { url: absolute, type: imageMimeType(absolute) };
}

const HTML_TAG_RE = /<(img|a)\b([^>]*)>/gi;
const HTML_ATTR_RE =
	/(\s+)([a-zA-Z_:][\w:.-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

/** Rewrite every <img src> and <a href> in rendered HTML to absolute URLs. */
async function absolutizeHtmlUrls(
	html: string,
	postDir: string,
	postPageUrl: URL,
	site: URL,
): Promise<string> {
	const tagMatches = [...html.matchAll(HTML_TAG_RE)];
	if (tagMatches.length === 0) return html;

	let result = "";
	let cursor = 0;

	for (const tagMatch of tagMatches) {
		const [fullTag, tagName, attrsStr] = tagMatch;
		const targetAttr = tagName.toLowerCase() === "img" ? "src" : "href";
		const tagIndex = tagMatch.index ?? 0;

		result += html.slice(cursor, tagIndex);

		const attrMatches = [...attrsStr.matchAll(HTML_ATTR_RE)];
		let rewrittenAttrs = "";
		let attrCursor = 0;
		let changed = false;

		for (const attrMatch of attrMatches) {
			const [fullAttr, ws, attrName, dqVal, sqVal, bareVal] = attrMatch;
			const attrIndex = attrMatch.index ?? 0;
			const rawValue = dqVal ?? sqVal ?? bareVal;

			if (attrName.toLowerCase() === targetAttr && rawValue !== undefined) {
				const resolved = await resolveReference(
					rawValue,
					postDir,
					postPageUrl,
					site,
				);
				rewrittenAttrs += attrsStr.slice(attrCursor, attrIndex);
				rewrittenAttrs += `${ws}${attrName}="${escapeXml(resolved.url)}"`;
				attrCursor = attrIndex + fullAttr.length;
				changed = true;
			}
		}

		if (changed) {
			rewrittenAttrs += attrsStr.slice(attrCursor);
			result += `<${tagName}${rewrittenAttrs}>`;
		} else {
			result += fullTag;
		}

		cursor = tagIndex + fullTag.length;
	}

	result += html.slice(cursor);
	return result;
}

export async function GET(context: APIContext) {
	const blog = await getSortedPosts();
	const site = context.site ?? new URL("https://duke486.com/");
	const faviconPath = pickChannelFavicon(siteConfig.favicon, defaultFavicons);
	const channelImageUrl = faviconPath.startsWith("/")
		? new URL(url(faviconPath), site).href
		: new URL(faviconPath, site).href;
	const feedUrl = new URL(url("/rss.xml"), site).href;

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
				allowedClasses: {
					code: [/^language-/],
				},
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
				const dimensions =
					cover.width && cover.height
						? ` width="${cover.width}" height="${cover.height}"`
						: "";
				customData =
					`<media:thumbnail url="${coverUrl}"${dimensions}/>` +
					`<media:content url="${coverUrl}" medium="image"${
						cover.type ? ` type="${cover.type}"` : ""
					}${dimensions}/>`;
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
			`<language>${escapeXml(siteConfig.lang.replace("_", "-"))}</language>`,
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
