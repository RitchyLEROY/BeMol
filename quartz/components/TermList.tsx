import { QuartzComponent, QuartzComponentConstructor, QuartzComponentProps } from "./types"
import { resolveRelative } from "../util/path"

const TermList: QuartzComponent = ({ allFiles, fileData }: QuartzComponentProps) => {
  const wanted = fileData.frontmatter?.listTag as string | undefined
  if (!wanted) return null

  const terms = allFiles
    .filter((file) => file.slug !== fileData.slug)
    .filter((file) =>
      (file.frontmatter?.tags ?? []).some(
        (tag: string) => tag.toLowerCase() === wanted.toLowerCase(),
      ),
    )
    .sort((a, b) => (a.frontmatter?.title ?? "").localeCompare(b.frontmatter?.title ?? ""))

  return (
    <ul class="term-list">
      {terms.map((file) => (
        <li>
          <a href={resolveRelative(fileData.slug!, file.slug!)} class="internal">
            {file.frontmatter?.title ?? file.slug}
          </a>
        </li>
      ))}
    </ul>
  )
}

export default (() => TermList) satisfies QuartzComponentConstructor