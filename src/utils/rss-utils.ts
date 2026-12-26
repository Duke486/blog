// Pure helpers for the RSS endpoint (src/pages/rss.xml.ts).
// Kept free of Astro/Vite imports so they can be unit-tested with plain Node.

const GITHUB_LEAF_RE = /^ {0,3}::github\{([^}]*)\}\s*$/;
const CONTAINER_OPEN_RE =
	/^ {0,3}(:{3,})([A-Za-z][\w-]*)(?:\[([^\]]*)\])?[ \t]*(\{[^}]*\})?[ \t]*(.*)$/;
const CONTAINER_CLOSE_RE = /^ {0,3}(:{3,})\s*$/;
const FENCE_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const GITHUB_ADMONITION_RE =
	/^(\s{0,3}>\s?)\[!(NOTE|TIP|IMPORTANT|CAUTION|WARNING)\]\s*$/i;

export interface FaviconLike {
	src: string;
	theme?: "light" | "dark";
	sizes?: string;
}

function quotePrefix(depth: number): string {
	return "> ".repeat(depth);
}

function quoteBlank(depth: number): string {
	return quotePrefix(depth).trimEnd();
}

function escapeMarkdownInline(text: string): string {
	return text.replace(/([\\`*_[\]])/g, "\\$1");
}

function extractAttr(attrs: string, name: string): string | undefined {
	const quoted = attrs.match(
		new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'}]+))`),
	);
	return quoted?.[1] ?? quoted?.[2] ?? quoted?.[3];
}

function directiveTitle(
	name: string,
	label: string | undefined,
	attrs: string | undefined,
	trailing: string,
): string {
	if (label?.trim()) return label.trim();
	const attrTitle = attrs ? extractAttr(attrs, "title") : undefined;
	if (attrTitle?.trim()) return attrTitle.trim();
	if (trailing.trim()) return trailing.trim();
	return name.toUpperCase();
}

/**
 * Convert remark-directive container blocks (:::warning ... :::), the
 * ::github leaf directive, and GitHub-style admonitions (> [!NOTE]) into
 * plain Markdown blockquotes/links that any RSS reader can render.
 *
 * The site renders these via remark-directive + rehype-components
 * (see astro.config.mjs); markdown-it, used for the feed, knows nothing
 * about them and would leak raw ::: syntax into the content.
 *
 * Fenced code blocks are passed through untouched, so a literal :::
 * inside a code sample stays literal. Container closing fences follow
 * the directive spec: a closing fence only closes the innermost open
 * container when it has at least as many colons as that opener.
 */
export function transformDirectives(markdown: string): string {
	const lines = markdown.split("\n");
	const out: string[] = [];
	const openColons: number[] = [];
	let fence: { marker: string; length: number } | null = null;

	for (const rawLine of lines) {
		const line = rawLine.replace(/\r$/, "");
		const depth = openColons.length;

		if (fence) {
			out.push(depth > 0 ? quotePrefix(depth) + line : line);
			const close = line.match(FENCE_RE);
			if (
				close &&
				close[1][0] === fence.marker &&
				close[1].length >= fence.length &&
				close[2].trim() === ""
			) {
				fence = null;
			}
			continue;
		}

		const fenceOpen = line.match(FENCE_RE);
		// A backtick fence's info string may not contain backticks.
		if (fenceOpen && !(fenceOpen[1][0] === "`" && fenceOpen[2].includes("`"))) {
			fence = { marker: fenceOpen[1][0], length: fenceOpen[1].length };
			out.push(depth > 0 ? quotePrefix(depth) + line : line);
			continue;
		}

		const github = line.match(GITHUB_LEAF_RE);
		if (github) {
			const repo = extractAttr(github[1], "repo")?.trim();
			if (repo?.includes("/")) {
				const prefix = quotePrefix(depth);
				out.push(quoteBlank(depth));
				out.push(
					`${prefix}[GitHub: ${escapeMarkdownInline(repo)}](https://github.com/${repo})`,
				);
				out.push(quoteBlank(depth));
				continue;
			}
		}

		const open = line.match(CONTAINER_OPEN_RE);
		if (open) {
			const [, colons, name, label, attrs, trailing] = open;
			out.push(quoteBlank(depth));
			openColons.push(colons.length);
			const nextDepth = openColons.length;
			const title = directiveTitle(name, label, attrs, trailing);
			out.push(`${quotePrefix(nextDepth)}**${escapeMarkdownInline(title)}**`);
			out.push(quoteBlank(nextDepth));
			continue;
		}

		const closeContainer = line.match(CONTAINER_CLOSE_RE);
		if (
			closeContainer &&
			depth > 0 &&
			closeContainer[1].length >= openColons[depth - 1]
		) {
			openColons.pop();
			out.push(quoteBlank(openColons.length));
			continue;
		}

		const admonition = line.match(GITHUB_ADMONITION_RE);
		if (admonition) {
			out.push(`${admonition[1]}**${admonition[2].toUpperCase()}**`);
			out.push(admonition[1].trimEnd());
			continue;
		}

		if (depth > 0) {
			out.push(line === "" ? quoteBlank(depth) : quotePrefix(depth) + line);
		} else {
			out.push(line);
		}
	}

	return out.join("\n");
}

/**
 * Resolve a path relative to a post's source directory, using POSIX
 * semantics regardless of the build platform. Returns a normalized
 * path relative to src/content/posts/, e.g. "HelloWorld/cover.jpeg".
 */
export function resolvePostRelativePath(
	postDir: string,
	relativePath: string,
): string {
	const segments: string[] = [];
	for (const segment of `${postDir}/${relativePath}`.split("/")) {
		if (segment === "" || segment === ".") continue;
		if (segment === "..") segments.pop();
		else segments.push(segment);
	}
	return segments.join("/");
}

const MIME_BY_EXTENSION: Record<string, string> = {
	png: "image/png",
	jpg: "image/jpeg",
	jpeg: "image/jpeg",
	webp: "image/webp",
	gif: "image/gif",
	avif: "image/avif",
	svg: "image/svg+xml",
};

export function imageMimeType(url: string): string | undefined {
	const extension = url.split(/[?#]/)[0].split(".").pop()?.toLowerCase();
	return extension ? MIME_BY_EXTENSION[extension] : undefined;
}

export function escapeXml(text: string): string {
	return text
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;");
}

function parseFaviconWidth(sizes: string | undefined): number {
	if (!sizes) return 0;
	const match = sizes.match(/(\d+)\s*x\s*(\d+)/i);
	return match ? Number.parseInt(match[1], 10) : 0;
}

/**
 * Pick the best channel <image> icon from configured/default favicons.
 * RSS 2.0 caps <image> width at 144px, so prefer light (or neutral)
 * icons up to 144px wide, choosing the largest eligible size.
 */
export function pickChannelFavicon(
	configured: FaviconLike[],
	defaults: FaviconLike[],
	fallback = "/favicon/favicon-light-128.png",
): string {
	const candidates = configured.length > 0 ? configured : defaults;
	if (candidates.length === 0) return fallback;

	const preferredTheme = candidates.filter((item) => item.theme !== "dark");
	const pool = preferredTheme.length > 0 ? preferredTheme : candidates;

	const withinSpec = pool
		.map((item) => ({ item, width: parseFaviconWidth(item.sizes) }))
		.filter(({ width }) => width > 0 && width <= 144)
		.sort((a, b) => b.width - a.width);

	if (withinSpec.length > 0) {
		return withinSpec[0].item.src;
	}

	return pool[0]?.src || fallback;
}
