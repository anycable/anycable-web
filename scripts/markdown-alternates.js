// Writes a Markdown version of every built page next to its HTML
// (dist/foo/index.html -> dist/foo/index.md) and links it from the page's
// <head>, so agents that ask for Markdown get the same content as the HTML.
import { readFileSync, writeFileSync } from "fs"
import { resolve, relative, dirname } from "path"
import { fileURLToPath } from "url"
import fg from "fast-glob"
import domino from "@mixmark-io/domino"
import TurndownService from "turndown"
import { gfm } from "turndown-plugin-gfm"

const SITE = "https://anycable.io"
const dist = resolve(dirname(fileURLToPath(import.meta.url)), "..", "dist")

// Pages that aren't content: the internal style sheet for the compare page.
const SKIP = new Set(["compare/nodejs-websocket/style/index.html"])

const NOISE = [
  "script", "style", "noscript", "template", "svg", "canvas", "button",
  "form", "input", "select", "textarea", "picture source",
  "header", "footer", "nav", "dialog",
  "[aria-hidden='true']", "[hidden]", ".live-map", ".heading-anchor", "img[alt='']", "img:not([alt])"
].join(", ")

const turndown = new TurndownService({
  headingStyle: "atx",
  codeBlockStyle: "fenced",
  bulletListMarker: "-",
  emDelimiter: "*"
})
turndown.use(gfm)
turndown.addRule("preWithoutCode", {
  filter: node => node.nodeName === "PRE" && !node.querySelector("code"),
  replacement: (_content, node) => `\n\n\`\`\`\n${node.textContent.replace(/\n+$/, "")}\n\`\`\`\n\n`
})
turndown.addRule("blockLink", {
  filter: node => node.nodeName === "A" && node.getAttribute("href") && !!node.querySelector("div, p, h1, h2, h3, h4, h5, h6"),
  replacement: (content, node) => {
    const text = content.replace(/^#+\s*/gm, "").split(/\s*\n+\s*/).filter(Boolean).join(" · ")
    return `\n\n[${text}](${node.getAttribute("href")})\n\n`
  }
})
turndown.addRule("iframe", {
  filter: "iframe",
  replacement: (_content, node) => {
    const src = node.getAttribute("src")
    const title = node.getAttribute("title") || "Embedded media"
    return src ? `\n\n[${title}](${src})\n\n` : ""
  }
})

const absolute = (value, pageUrl) => {
  if (!value || /^(mailto|tel|javascript|data):/.test(value)) return value
  try {
    return new URL(value, pageUrl).href
  } catch {
    return value
  }
}

const pagePath = file => "/" + file.replace(/index\.html$/, "")

let written = 0

for (const file of fg.sync("**/index.html", { cwd: dist })) {
  if (SKIP.has(file)) continue

  const htmlPath = resolve(dist, file)
  const html = readFileSync(htmlPath, "utf8")
  if (/http-equiv=["']?refresh/i.test(html)) continue

  const doc = domino.createDocument(html)
  const path = pagePath(file)
  const pageUrl = SITE + path

  const root = doc.querySelector("main") || doc.querySelector("article") || doc.body
  root.querySelectorAll(NOISE).forEach(el => el.remove())
  root.querySelectorAll("a img").forEach(img => { if (img.closest("a").textContent.trim()) img.remove() })
  root.querySelectorAll("th br, td br").forEach(br => br.replaceWith(doc.createTextNode(" ")))
  root.querySelectorAll("a[href]").forEach(a => a.setAttribute("href", absolute(a.getAttribute("href"), pageUrl)))
  root.querySelectorAll("img[src]").forEach(img => img.setAttribute("src", absolute(img.getAttribute("src"), pageUrl)))

  // Verbatim license texts (/notice) become fenced blocks. Turndown collapses
  // whitespace outside <pre>, so each text is swapped for a placeholder here
  // and put back after the cleanup below.
  const verbatim = []
  root.querySelectorAll("code.license").forEach(code => {
    const text = code.textContent.replace(/[ \t]+$/gm, "").replace(/^\n+|\n+$/g, "")
    const fence = "`".repeat(Math.max(3, ...(text.match(/`+/g) || []).map(m => m.length + 1)))
    verbatim.push(`${fence}text\n${text}\n${fence}`)
    code.replaceWith(doc.createTextNode(`VERBATIMBLOCK${verbatim.length - 1}`))
  })

  let markdown = turndown.turndown(root.innerHTML)

  if (!root.querySelector("h1")) {
    const title = doc.querySelector("title")?.textContent.trim()
    const description = doc.querySelector("meta[name='description']")?.getAttribute("content")?.trim()
    const intro = [title && `# ${title}`, description && `> ${description}`].filter(Boolean).join("\n\n")
    markdown = `${intro}\n\n${markdown}`
  }

  markdown = markdown.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim() + "\n"
  markdown = markdown.replace(/^VERBATIMBLOCK(\d+)$/gm, (_m, i) => verbatim[Number(i)])
  writeFileSync(htmlPath.replace(/\.html$/, ".md"), markdown)

  const link = `<link rel="alternate" type="text/markdown" href="${path}index.md">`
  if (!html.includes(link)) writeFileSync(htmlPath, html.replace("</head>", `  ${link}\n</head>`))

  written++
  console.log(`${relative(process.cwd(), htmlPath.replace(/\.html$/, ".md"))}  ${markdown.length} chars`)
}

console.log(`Markdown alternates: ${written} pages`)
