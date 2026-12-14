import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

// Answers are untrusted: keep formatting, not remote images, links or HTML.
export function AssistantText({ text }: { text: string }) {
  return <div className="assistant-text">
    <Markdown remarkPlugins={[remarkGfm]} skipHtml unwrapDisallowed allowedElements={['p', 'strong', 'em', 'del', 'ul', 'ol', 'li', 'br', 'code', 'pre', 'blockquote',
      'h1', 'h2', 'h3', 'h4', 'hr', 'table', 'thead', 'tbody', 'tr', 'th', 'td']}>
      {text}
    </Markdown>
  </div>;
}
