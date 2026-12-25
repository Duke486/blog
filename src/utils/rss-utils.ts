// Pure helpers for the RSS endpoint (src/pages/rss.xml.ts).
// Kept free of Astro imports so they can be unit-tested with plain Node.

const GITHUB_LEAF_RE = /^ {0,3}::github\{([^}]*)\}\s*$/;
const CONTAINER_OPEN_RE =
	/^ {0,3}(:{3,})([A-Za-z][\w-]*)(?:\[([^\]]*)\])?[ \t]*(\{[^}]*\})?[ \t]*(.*)$/;
const CONTAINER_CLOSE_RE = /^ {0,3}:{3,}\s*$/;
const FENCE_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const GITHUB_ADMONITION_RE =
	/^(\s{0,3}>\s?)\[!(NOTE|TIP|IMPORTANT|CAUTION|WARNING)\]\s*$/i;

function quotePrefix(depth: number): string {
	return "> ".repeat(depth);
}

function quoteBlank(depth: number): string {
	return quotePrefix(depth).trimEnd();
}

function escapeMarkdownInline(text: string): string {
	return text.replace(/([\\`*_[\]])/g, "\\$1");
}

function directiveTitle(
	name: string,
	label: string | undefined,
	attrs: string | undefined,
	trailing: string,
): string {
	if (label?.trim()) return label.trim();
	const attrTitle = attrs?.match(/title\s*=\s*"([^"]*)"/)?.[1];
	if (attrTitle?.trim()) return attrTitle.trim();
	if (trailing.trim()) return trailing.trim();
	return name.toUpperCase();
}

/**
 * Convert remark-directive container blocks (:::warning ... :::), the
 * ::github leaf directive, and GitHub-style admonitions (> [!NOTE]) into
 * plain Markdown blockquotes that any RSS reader can render.
 *
 * The site renders these via remark-directive + rehype-components
 * (see astro.config.mjs); markdown-it, used for the feed, knows nothing
 * about them and would leak the raw ::: syntax into the content.
 *
 * Fenced code blocks are passed through untouched, so a literal :::
 * inside a code sample stays literal. A closing ::: with no matching
 * opener is left as-is, matching how the site renders it (plain text).
 */
export function transformDirectives(markdown: string): string {
	const lines = markdown.split("\n");
	const out: string[] = [];
	// Stack of open container directives; only the depth matters because
	// a closing fence always closes the innermost open block.
	let depth = 0;
	let fence: { marker: string; length: number } | null = null;

	for (const rawLine of lines) {
		const line = rawLine.replace(/\r$/, "");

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
			const repo = github[1].match(/repo\s*=\s*"([^"]+)"/)?.[1];
			if (repo) {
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
			const [, , name, label, attrs, trailing] = open;
			out.push(quoteBlank(depth));
			depth += 1;
			const title = directiveTitle(name, label, attrs, trailing);
			out.push(`${quotePrefix(depth)}**${escapeMarkdownInline(title)}**`);
			out.push(quoteBlank(depth));
			continue;
		}

		if (depth > 0 && CONTAINER_CLOSE_RE.test(line)) {
			depth -= 1;
			out.push(quoteBlank(depth));
			continue;
		}

		const admonition = line.match(GITHUB_ADMONITION_RE);
		if (admonition) {
			out.push(`${admonition[1]}**${admonition[2].toUpperCase()}**`);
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
