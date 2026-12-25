import React, { Component } from 'react';
import { vfbIdFromUrl, vfbQueryFromUrl, chatQueryFromUrl, parseInline, parseBlocks, formatCell, sortRows, wrapLabel, layoutGraph, safeHref, termName } from './chatClient';
import { chatStore } from './chatStore';
import STYLES from './chatStyles';

const MAX_TERM_CHIPS = 12;

/** A link from the service: a term, a VFB query, a further question, or the web. */
export function ChatLink ({ href, title, children }) {
  var store = chatStore();
  var id = vfbIdFromUrl(href);
  if (id !== undefined) {
    return <button type="button" style={STYLES.termLink} title="Open its image on this template, or its Term Info if there is none" onClick={() => store.showTerm(id, undefined, true)}>{children}</button>;
  }
  var query = vfbQueryFromUrl(href);
  if (query !== undefined && typeof window.vfbRunQuery === 'function') {
    return (<button type="button" style={STYLES.termLink} title={title || 'Run this query'}
      onClick={() => {
        if (window.vfbRunQuery(query.id, query.query) !== true) {
          window.open(href, '_blank', 'noopener');
        }
      }}>{children}</button>);
  }
  var question = chatQueryFromUrl(href);
  if (question !== undefined) {
    return <button type="button" style={STYLES.askLink} title="Ask this" onClick={() => store.say(question)}>{children}</button>;
  }
  return safeHref(href) ? <a href={href} title={title} target="_blank" rel="noopener noreferrer" style={STYLES.link}>{children}</a> : <span>{children}</span>;
}

function renderTokens (tokens) {
  return tokens.map(function (token, index) {
    if (token.type === 'bold') {
      return <strong key={index}>{renderTokens(token.children)}</strong>;
    }
    if (token.type === 'code') {
      return <code key={index} style={STYLES.code}>{token.text}</code>;
    }
    if (token.type === 'link') {
      return <ChatLink key={index} href={token.href} title={token.title}>{token.text}</ChatLink>;
    }
    return <React.Fragment key={index}>{token.text}</React.Fragment>;
  });
}

function Inline ({ text }) {
  return <React.Fragment>{renderTokens(parseInline(text))}</React.Fragment>;
}

function Prose ({ content }) {
  return parseBlocks(content).map(function (block, index) {
    if (block.type === 'heading') {
      return <div key={index} style={STYLES.heading}><Inline text={block.text} /></div>;
    }
    if (block.type === 'list') {
      return <ul key={index} style={STYLES.list}>{block.items.map((item, i) => <li key={i}><Inline text={item} /></li>)}</ul>;
    }
    if (block.type === 'table') {
      return (<div key={index} style={STYLES.tableWrap}>
        <table style={STYLES.table}>
          <thead><tr>{block.header.map((cell, c) => <th key={c} style={STYLES.th}><Inline text={cell} /></th>)}</tr></thead>
          <tbody>{block.rows.map((row, r) => <tr key={r}>{row.map((cell, c) => <td key={c} style={STYLES.td}><Inline text={cell} /></td>)}</tr>)}</tbody>
        </table>
      </div>);
    }
    return <p key={index} style={STYLES.paragraph}><Inline text={block.text} /></p>;
  });
}

/** Result table: the rows behind an answer, sortable, folded unless it is the answer. */
class ResultTable extends Component {
  constructor (props) {
    super(props);
    this.state = { open: Boolean(props.table.kind), key: props.table.sortKey, descending: true };
  }

  sortBy (key) {
    this.setState(state => ({ key: key, descending: state.key === key ? !state.descending : key !== 'name' }));
  }

  header (key, label, hint) {
    var active = this.state.key === key;
    return (<th key={key} style={key === 'name' ? STYLES.th : STYLES.thNumber} aria-sort={active ? (this.state.descending ? 'descending' : 'ascending') : 'none'}>
      <button type="button" style={STYLES.sortButton} title={hint} onClick={() => this.sortBy(key)}>{label}{active ? (this.state.descending ? ' ▾' : ' ▴') : ''}</button>
    </th>);
  }

  render () {
    var table = this.props.table;
    var columns = table.columns || [];
    var rows = sortRows(table.rows || [], this.state.key, this.state.descending);
    var thumbs = rows.some(row => row.thumbnail);
    var count = typeof table.count === 'number' && table.count > rows.length ? rows.length + ' of ' + formatCell(table.count) : String(rows.length);
    return (<div style={STYLES.section}>
      <button type="button" style={STYLES.fold} aria-expanded={this.state.open} onClick={() => this.setState({ open: !this.state.open })}>
        {this.state.open ? '▾ ' : '▸ '}{table.title} ({count})
      </button>
      {this.state.open && (<div style={STYLES.resultWrap}>
        <table style={STYLES.resultTable}>
          <thead><tr>{thumbs && <th style={STYLES.th} />}{this.header('name', 'Name')}{columns.map(column => this.header(column.key, column.label, column.hint))}</tr></thead>
          <tbody>{rows.map((row, r) => (<tr key={r}>
            {thumbs && <td style={STYLES.td}>{row.thumbnail && <img src={row.thumbnail} alt="" style={STYLES.rowThumb} />}</td>}
            <td style={STYLES.td}>
              {row.reportUrl ? <ChatLink href={row.reportUrl}>{row.name}</ChatLink> : row.name}
              {(row.links || []).map((link, i) => <span key={i}>{' '}<ChatLink href={link.url}>{link.label}</ChatLink></span>)}
            </td>
            {columns.map(column => <td key={column.key} style={column.align === 'left' ? STYLES.td : STYLES.tdNumber}>{formatCell((row.cells || {})[column.key])}</td>)}
          </tr>))}</tbody>
        </table>
      </div>)}
      {this.state.open && table.queryUrl && <div style={STYLES.more}><ChatLink href={table.queryUrl}>Open all results</ChatLink></div>}
    </div>);
  }
}

/** Connectivity graph: senders left, receivers right, line width by weight. */
class ResultGraph extends Component {
  constructor (props) {
    super(props);
    this.state = { open: !props.folded };
  }

  render () {
    var graph = this.props.graph;
    var layout = layoutGraph(graph);
    if (layout.edges.length === 0) {
      return null;
    }
    var half = layout.box / 2;
    var store = chatStore();
    return (<div style={STYLES.section}>
      <button type="button" style={STYLES.fold} aria-expanded={this.state.open} onClick={() => this.setState({ open: !this.state.open })}>
        {this.state.open ? '▾ ' : '▸ '}{graph.title || 'Graph'}
      </button>
      {this.state.open && (<svg viewBox={'0 0 ' + layout.width + ' ' + layout.height} style={STYLES.graph} role="group" aria-label={graph.title || 'Graph'}>
        {layout.edges.map(function (edge, i) {
          var across = edge.target.x === edge.source.x ? 0 : (edge.target.x > edge.source.x ? half : -half);
          var x1 = edge.source.x + across;
          var x2 = edge.target.x - across;
          return (<g key={i}>
            <path d={'M' + x1 + ' ' + edge.source.y + ' C' + (x1 + x2) / 2 + ' ' + edge.source.y + ' ' + (x1 + x2) / 2 + ' ' + edge.target.y + ' ' + x2 + ' ' + edge.target.y}
              fill="none" stroke="#6fd3ff" strokeOpacity="0.7" strokeWidth={edge.width}>
              <title>{edge.source.label + (graph.directed === false ? ' – ' : ' → ') + edge.target.label + (edge.label ? ': ' + edge.label : '')}</title>
            </path>
            {edge.weight > 0 && <text x={x2 + (across > 0 ? -6 : 6)} y={edge.target.y - 5} textAnchor={across > 0 ? 'end' : 'start'} fontSize="10" fill="#dcdcdc">{formatCell(edge.weight)}</text>}
          </g>);
        })}
        {layout.nodes.map(function (node) {
          var known = /^(?:FBbt|VFB)[A-Za-z]*_/.test(node.id);
          var lines = wrapLabel(node.label, 23, 3);
          var open = () => store.showTerm(node.id, node.label, true);
          return (<g key={node.id} style={known ? STYLES.graphNode : undefined} role={known ? 'button' : undefined} tabIndex={known ? 0 : undefined}
            onClick={known ? open : undefined} onKeyDown={known ? event => event.key === 'Enter' && open() : undefined}>
            <title>{node.label}</title>
            <rect x={node.x - half} y={node.y - 20} width={layout.box} height={40} rx={5} fill="#101820" stroke="#284a6b" />
            {lines.map((line, i) => <text key={i} x={node.x} y={node.y + 3.5 + (i - (lines.length - 1) / 2) * 11.5} textAnchor="middle" fontSize="10" fill="#dcecff">{line}</text>)}
          </g>);
        })}
      </svg>)}
    </div>);
  }
}

function UndoButton ({ message }) {
  var store = chatStore();
  var status = store.changeState(message.changeSet);
  if (status === 'applied') {
    return <button type="button" style={STYLES.secondary} onClick={() => store.undo(message.changeSet)}>Undo</button>;
  }
  return status === 'undone' ? <span style={STYLES.hint}>Undone</span> : null;
}

/* What "show X" did, with the term's other images on this template to pick from. */
function Shown ({ message }) {
  var store = chatStore();
  var others = message.others || [];
  return (<div style={STYLES.shown}>
    <div>{message.content}</div>
    <div style={STYLES.buttons}>
      <UndoButton message={message} />
      <button type="button" style={STYLES.secondary} title={'Term Info for ' + message.term.label} onClick={() => store.openTerm(message.term.id)}>Term Info</button>
      <button type="button" style={STYLES.secondary} onClick={() => store.say('What is ' + message.term.label + '?')}>Ask about it</button>
    </div>
    {others.length > 0 && (<details style={STYLES.choices}>
      <summary style={STYLES.summary}>Other images on this template ({others.length})</summary>
      {others.map(image => (
        <button key={image.id} type="button" style={STYLES.choice} title={'Add to scene: ' + image.label} onClick={() => store.showTerm(image.id, image.label)}>
          {image.thumbnail && <img src={image.thumbnail} alt="" style={STYLES.choiceThumb} />}
          <span style={STYLES.choiceName}>{image.label}</span>
        </button>
      ))}
    </details>)}
  </div>);
}

function About ({ items }) {
  var store = chatStore();
  return (<div style={STYLES.chips}>
    {items.map(item => <button key={item.id} type="button" style={STYLES.chip} onClick={() => store.askAboutItem(item)}>{item.label}</button>)}
  </div>);
}

function Answer ({ message, busy }) {
  var store = chatStore();
  var terms = (message.terms || []).filter(term => term && term.id && termName(term)).slice(0, MAX_TERM_CHIPS);
  var images = (message.images || []).filter(image => image && image.id && image.thumbnail);
  var followOns = (message.followOns || []).filter(chip => chip && chip.label);
  var tables = message.tables || [];
  return (<div style={STYLES.assistant} className="vfbChatAnswer">
    <Prose content={message.content} />
    {message.about && <About items={message.about} />}
    {tables.map((table, i) => <ResultTable key={i} table={table} />)}
    {(message.graphs || []).map((graph, i) => <ResultGraph key={i} graph={graph} folded={tables.some(table => table.kind === 'partners')} />)}
    {images.length > 0 && (<div style={STYLES.thumbs}>
      {images.map((image, i) => (
        <button key={i} type="button" style={STYLES.thumbButton} title={'Add to scene: ' + (image.label || image.id)} onClick={() => store.showTerm(image.id, image.label || image.id)}>
          <img src={image.thumbnail} alt={image.label || image.id} style={STYLES.thumb} />
        </button>
      ))}
    </div>)}
    {terms.length > 0 && (<div>
      <div style={STYLES.label}>Show in the scene</div>
      <div style={STYLES.chips}>{terms.map((term, i) => <button key={i} type="button" style={STYLES.termChip} title={termName(term)} onClick={() => store.showTerm(term.id, termName(term))}>{termName(term)}</button>)}</div>
    </div>)}
    {!message.streaming && followOns.length > 0 && (<div>
      <div style={STYLES.label}>Ask next</div>
      <div style={STYLES.chips}>
        {followOns.map(function (chip, i) {
          if (chip.kind === 'vfb') {
            var id = vfbIdFromUrl(chip.url);
            return id === undefined ? null : <button key={i} type="button" style={STYLES.termChip} onClick={() => store.showTerm(id, chip.label, true)}>{chip.label}</button>;
          }
          return <button key={i} type="button" style={STYLES.chip} disabled={busy} onClick={() => store.askChip(chip)}>{chip.label}</button>;
        })}
      </div>
    </div>)}
    {(message.sources || []).length > 0 && (<div style={STYLES.sources}>Sources: {message.sources.map((source, i) => (
      <span key={i}>{i > 0 ? ', ' : ''}<ChatLink href={source.url} title={source.title}>{source.label}</ChatLink></span>
    ))}</div>)}
  </div>);
}

/** The steps so far and a clock, while an answer is built. */
export function Progress ({ steps, elapsed }) {
  return steps.length === 0 ? null : (<div style={STYLES.progress} role="status">
    {steps.map((step, i) => <div key={i} style={i === steps.length - 1 ? STYLES.stepNow : STYLES.stepDone}>{i === steps.length - 1 ? step + '… ' + elapsed + ' s' : step}</div>)}
    {elapsed >= 5 && <div style={STYLES.hint}>{elapsed < 120
      ? 'Answers are built from live VFB queries and can take a minute or more.'
      : 'This is taking longer than usual. You can stop and try again later.'}</div>}
  </div>);
}

export default function ChatMessage ({ message, busy }) {
  switch (message.role) {
  case 'user':
    return <div style={STYLES.user}>{message.content}</div>;
  case 'error':
    return <div style={STYLES.error} role="alert">{message.content}</div>;
  case 'note':
    return <div style={STYLES.note}>{message.content}{message.about && <About items={message.about} />}</div>;
  case 'action':
    return <div style={STYLES.note}>{message.content}{' '}<UndoButton message={message} /></div>;
  case 'shown':
    return <Shown message={message} />;
  case 'proposal':
    // Stored by an earlier version, in this browser tab.
    return null;
  default:
    return <Answer message={message} busy={busy} />;
  }
}
