import { Fragment, type ReactNode } from 'react';
import {
  Code,
  Emphasis,
  Link,
  List,
  ListItem,
  Paragraph,
  Preformatted,
  Strong,
  Text,
  View,
} from '@hozo/core';
import {
  normalizeContentText,
  parseContentMarkdown,
  type ContentBlockNode,
  type ContentFieldValue,
  type ContentInlineNode,
} from '@ankiniki/shared';

export interface CardBodyProps {
  text: ContentFieldValue;
  appearance?: 'light' | 'dark';
  /** The host owns navigation; links delegate here when provided. */
  onOpenLink?: (url: string) => void;
}

function renderInlineNodes(
  nodes: ContentInlineNode[],
  dark: boolean,
  onOpenLink: ((url: string) => void) | undefined,
  prefix: string
): ReactNode[] {
  return nodes.map((node, index) => {
    const key = `${prefix}-${index}`;
    switch (node.type) {
      case 'text':
        return <Fragment key={key}>{node.value}</Fragment>;
      case 'strong':
        return (
          <Strong key={key} className='font-semibold'>
            {renderInlineNodes(node.children, dark, onOpenLink, `${key}-s`)}
          </Strong>
        );
      case 'emphasis':
        return (
          <Emphasis key={key} className='italic'>
            {renderInlineNodes(node.children, dark, onOpenLink, `${key}-e`)}
          </Emphasis>
        );
      case 'code':
        return (
          <Code
            key={key}
            className={
              dark
                ? 'rounded bg-inset-night px-1.5 py-0.5 font-mono text-base'
                : 'rounded bg-inset px-1.5 py-0.5 font-mono text-base'
            }
          >
            {node.value}
          </Code>
        );
      case 'link':
        return (
          <Link
            key={key}
            href={node.href}
            external
            className={
              dark
                ? 'text-accent-night underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-night'
                : 'text-accent underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent'
            }
            onPress={
              onOpenLink
                ? event => {
                    event.preventDefault();
                    onOpenLink(node.href);
                  }
                : undefined
            }
          >
            {renderInlineNodes(node.label, dark, onOpenLink, `${key}-l`)}
          </Link>
        );
      case 'lineBreak':
        return <Fragment key={key}>{'\n'}</Fragment>;
    }
  });
}

function renderBlocks(
  blocks: ContentBlockNode[],
  dark: boolean,
  onOpenLink: ((url: string) => void) | undefined
): ReactNode[] {
  return blocks.map((block, index) => {
    const key = `b-${index}`;
    switch (block.type) {
      case 'paragraph':
        return (
          <Paragraph
            key={key}
            className='m-0 whitespace-pre-wrap wrap-anywhere text-lg leading-relaxed'
          >
            {renderInlineNodes(block.children, dark, onOpenLink, `${key}-p`)}
          </Paragraph>
        );
      case 'list':
        return (
          <List
            key={key}
            ordered={block.ordered}
            className={
              block.ordered
                ? 'm-0 flex list-decimal flex-col gap-1.5 pl-6 text-lg leading-relaxed'
                : 'm-0 flex list-disc flex-col gap-1.5 pl-6 text-lg leading-relaxed'
            }
          >
            {block.items.map((item, itemIndex) => (
              <ListItem
                key={`${key}-i-${itemIndex}`}
                className='whitespace-pre-wrap wrap-anywhere'
              >
                {renderInlineNodes(
                  item,
                  dark,
                  onOpenLink,
                  `${key}-i-${itemIndex}`
                )}
              </ListItem>
            ))}
          </List>
        );
      case 'codeBlock':
        return (
          <View
            key={key}
            className={
              dark
                ? 'min-w-0 max-w-full overflow-x-auto rounded-xl border border-line-night bg-inset-night p-4'
                : 'min-w-0 max-w-full overflow-x-auto rounded-xl border border-line bg-inset p-4'
            }
          >
            <Preformatted className='m-0 whitespace-pre font-mono text-sm leading-relaxed'>
              <Code>{block.code}</Code>
            </Preformatted>
          </View>
        );
    }
  });
}

/**
 * Renders plain lesson text literally (v1 and explicit v2 plain) or renders
 * Ankiniki's constrained Markdown subset (v2 markdown) using Hozo primitives.
 */
export function CardBody({
  text,
  appearance = 'light',
  onOpenLink,
}: CardBodyProps) {
  const normalized = normalizeContentText(text);
  if (normalized.format === 'plain') {
    return (
      <Text className='block whitespace-pre-wrap wrap-anywhere text-lg leading-relaxed'>
        {normalized.text}
      </Text>
    );
  }
  const blocks = parseContentMarkdown(normalized.text);
  const dark = appearance === 'dark';
  return (
    <View className='flex min-w-0 flex-col gap-3'>
      {renderBlocks(blocks, dark, onOpenLink)}
    </View>
  );
}
