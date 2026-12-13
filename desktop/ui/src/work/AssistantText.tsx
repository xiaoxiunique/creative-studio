import Markdown from 'react-markdown';

// Answers are untrusted: keep formatting, not remote images, links or HTML.
export function AssistantText({ text }: { text: string }) {
  return <div className="assistant-text">
    <Markdown skipHtml unwrapDisallowed allowedElements={['p', 'strong', 'em', 'ul', 'ol', 'li', 'br', 'code', 'pre', 'blockquote']}>
      {text}
    </Markdown>
  </div>;
}
