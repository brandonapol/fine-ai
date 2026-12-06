import MarkdownIt from "markdown-it";

const renderer = MarkdownIt({ html: false, linkify: true, breaks: false }).disable("image");

const defaultLinkOpen =
  renderer.renderer.rules.link_open ??
  ((tokens, index, options, _env, self) => self.renderToken(tokens, index, options));

renderer.renderer.rules.link_open = (tokens, index, options, env, self) => {
  tokens[index]?.attrSet("rel", "noopener noreferrer nofollow");
  tokens[index]?.attrSet("target", "_blank");
  return defaultLinkOpen(tokens, index, options, env, self);
};

export const renderMarkdown = (source: string): string => renderer.render(source);
