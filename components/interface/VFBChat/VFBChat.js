import React, { Component } from 'react';
import { chatBaseUrl, sceneForChat, createSseParser, vfbIdFromUrl, chatQueryFromUrl, mentionsSelection, parseInline, parseBlocks, transcriptOf } from './chatClient';

/*
 * Chat tab: ask VFB questions from inside the viewer.
 *
 * It talks to the VFB chat service by plain fetch (not the websocket) and sends
 * what is in the scene with each question, so "this neuron" and "what is in my
 * scene" can be answered. It reads the scene, and loads terms the user clicks,
 * only through window.vfbScene (see utils/sceneBridge.js).
 *
 * This first version is read-only from the model's side: nothing in an answer
 * changes the scene by itself. A term opens when the user clicks it.
 */

const STYLES = {
  root: { display: 'flex', flexDirection: 'column', height: '100%', width: '100%', background: '#1e1e1e', color: '#e6e6e6', fontSize: '13px', lineHeight: 1.45 },
  log: { flex: 1, overflowY: 'auto', padding: '10px 12px' },
  intro: { color: '#c8c8c8', marginBottom: '10px' },
  user: { margin: '8px 0 8px 15%', padding: '7px 10px', borderRadius: '10px 10px 2px 10px', background: '#0a5f85', color: '#ffffff', whiteSpace: 'pre-wrap' },
  assistant: { margin: '8px 10% 8px 0', padding: '8px 10px', borderRadius: '10px 10px 10px 2px', background: '#2e2e2e' },
  error: { margin: '8px 0', padding: '7px 10px', borderRadius: '6px', background: '#4a1f1f', color: '#f6b6b6' },
  progress: { margin: '8px 10% 8px 0', padding: '8px 10px', borderRadius: '10px 10px 10px 2px', background: '#262626', color: '#c8c8c8' },
  stepDone: { color: '#9a9a9a' },
  stepNow: { color: '#ffffff' },
  hint: { marginTop: '6px', color: '#b8b8b8', fontSize: '11px' },
  note: { margin: '8px 0', padding: '7px 10px', borderRadius: '6px', background: '#2b2410', color: '#f5e3b0' },
  askLink: { background: 'none', border: 0, padding: 0, color: '#dff7e7', cursor: 'pointer', font: 'inherit', textDecoration: 'underline' },
  paragraph: { margin: '0 0 8px 0' },
  heading: { margin: '4px 0 6px 0', fontWeight: 'bold', fontSize: '14px' },
  list: { margin: '0 0 8px 0', paddingLeft: '18px' },
  tableWrap: { overflowX: 'auto', margin: '0 0 8px 0' },
  table: { borderCollapse: 'collapse', fontSize: '12px' },
  th: { textAlign: 'left', padding: '3px 8px', borderBottom: '1px solid #666666', color: '#dcdcdc' },
  td: { padding: '3px 8px', borderBottom: '1px solid #3a3a3a', verticalAlign: 'top' },
  code: { fontFamily: 'monospace', background: '#3a3a3a', padding: '0 3px', borderRadius: '3px' },
  termLink: { background: 'none', border: 0, padding: 0, color: '#6fd3ff', cursor: 'pointer', font: 'inherit', textDecoration: 'underline' },
  link: { color: '#6fd3ff' },
  chips: { display: 'flex', flexWrap: 'wrap', gap: '6px', marginTop: '6px' },
  chip: { padding: '4px 10px', borderRadius: '14px', border: '1px solid #29543a', background: '#173522', color: '#dff7e7', cursor: 'pointer', fontSize: '12px' },
  termChip: { padding: '4px 10px', borderRadius: '14px', border: '1px solid #284a6b', background: '#101820', color: '#9ecbff', cursor: 'pointer', fontSize: '12px' },
  label: { marginTop: '8px', color: '#b8b8b8', fontSize: '11px', textTransform: 'uppercase', letterSpacing: '0.5px' },
  thumbs: { display: 'flex', flexWrap: 'wrap', gap: '6px', marginTop: '6px' },
  thumbButton: { background: '#000000', border: '1px solid #444444', borderRadius: '4px', padding: 0, cursor: 'pointer' },
  thumb: { display: 'block', maxHeight: '72px', maxWidth: '120px' },
  form: { display: 'flex', gap: '6px', padding: '8px 12px', borderTop: '1px solid #3a3a3a' },
  input: { flex: 1, minWidth: 0, resize: 'none', background: '#2e2e2e', color: '#ffffff', border: '1px solid #5d5d5d', borderRadius: '6px', padding: '6px 8px', font: 'inherit' },
  send: { padding: '6px 14px', borderRadius: '6px', border: 0, background: '#0ab7fe', color: '#10222b', fontWeight: 'bold', cursor: 'pointer' },
  stop: { padding: '6px 14px', borderRadius: '6px', border: '1px solid #707070', background: 'transparent', color: '#ffffff', cursor: 'pointer' },
  notice: { padding: '0 12px 8px 12px', color: '#b8b8b8', fontSize: '11px' }
};

const MAX_TERM_CHIPS = 12;

export default class VFBChat extends Component {

  constructor (props) {
    super(props);
    this.state = { messages: [], input: '', busy: false, steps: [], elapsed: 0 };
    this.timer = undefined;
    this.nextId = 1;
    this.chatContext = undefined;
    this.controller = undefined;
    this.logRef = React.createRef();
    this.send = this.send.bind(this);
    this.stop = this.stop.bind(this);
    this.onSubmit = this.onSubmit.bind(this);
    this.onKeyDown = this.onKeyDown.bind(this);
    this.openTerm = this.openTerm.bind(this);
  }

  componentDidUpdate (prevProps, prevState) {
    if (prevState.messages !== this.state.messages || prevState.steps !== this.state.steps) {
      var log = this.logRef.current;
      if (log) {
        log.scrollTop = log.scrollHeight;
      }
    }
  }

  componentWillUnmount () {
    this.stop();
    this.stopClock();
  }

  /*
   * An answer takes from twenty seconds to well over a minute, and the service
   * can be silent for half a minute while it plans. A status line alone looked
   * stuck, so the steps so far are listed and a clock runs beside the current one.
   */
  startClock () {
    var self = this;
    var started = Date.now();
    this.stopClock();
    this.timer = setInterval(function () {
      self.setState({ elapsed: Math.round((Date.now() - started) / 1000) });
    }, 1000);
  }

  stopClock () {
    if (this.timer !== undefined) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  // FlexLayout calls this on the other panels; nothing to recompute here.
  resize () { }

  snapshot () {
    try {
      return window.vfbScene ? window.vfbScene.snapshot() : undefined;
    } catch (e) {
      return undefined;
    }
  }

  /* Load a term the user clicked. One change set per click, tagged as chat. */
  openTerm (id, label) {
    if (window.vfbScene) {
      window.vfbScene.apply([{ op: 'add', ids: [id] }, { op: 'focus', id: id }], { source: 'chat', label: label || id });
    } else if (typeof window.addVfbId === 'function') {
      window.addVfbId([id]);
    }
  }

  stop () {
    if (this.controller) {
      this.controller.abort();
      this.controller = undefined;
    }
  }

  onSubmit (event) {
    event.preventDefault();
    this.send(this.state.input);
  }

  onKeyDown (event) {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      this.send(this.state.input);
    }
    // Keep the viewer's keyboard shortcuts from firing while typing.
    event.stopPropagation();
  }

  send (text, focus) {
    var question = String(text || '').trim();
    if (question === '' || this.state.busy) {
      return;
    }
    var self = this;
    var userMessage = { id: this.nextId++, role: 'user', content: question };
    var outgoing = this.state.messages.concat([userMessage]);
    var shown = outgoing;
    var scene = this.snapshot();
    if (mentionsSelection(question) && scene && Array.isArray(scene.selected) && scene.selected.length === 0) {
      // The service cannot say this: it only sees that no id was selected.
      shown = outgoing.concat([{ id: this.nextId++, role: 'note', content: 'Nothing is selected in the viewer. Select an item first, or name it in your question.' }]);
    }
    var answerId = this.nextId++;
    this.setState({ messages: shown, input: '', busy: true, steps: ['Thinking'], elapsed: 0 });
    this.startClock();

    var update = function (change) {
      self.setState(function (state) {
        var found = false;
        var messages = state.messages.map(function (message) {
          if (message.id === answerId) {
            found = true;
            return Object.assign({}, message, change(message));
          }
          return message;
        });
        if (!found) {
          messages = messages.concat([Object.assign({ id: answerId, role: 'assistant', content: '' }, change({ content: '' }))]);
        }
        return { messages: messages };
      });
    };
    var finish = function (errorText) {
      self.controller = undefined;
      self.stopClock();
      self.setState(function (state) {
        var messages = state.messages;
        if (errorText) {
          messages = messages.concat([{ id: self.nextId++, role: 'error', content: errorText }]);
        }
        return { messages: messages, busy: false, steps: [], elapsed: 0 };
      });
    };

    var done = false;
    var feed = createSseParser(function (name, data) {
      if (name === 'status') {
        var step = String(data.message || '').replace(/[.\u2026\s]+$/, '');
        if (step !== '') {
          self.setState(function (state) {
            return state.steps[state.steps.length - 1] === step ? null : { steps: state.steps.concat([step]) };
          });
        }
      } else if (name === 'delta') {
        var chunk = String(data.text || '');
        // The answer is arriving: the step list has done its job.
        if (self.state.steps.length > 0) {
          self.setState({ steps: [] });
        }
        update(function (message) {
          return { content: message.content + chunk, streaming: true };
        });
      } else if (name === 'draft_discarded') {
        update(function () {
          return { content: '', streaming: true };
        });
      } else if (name === 'result') {
        done = true;
        if (data.context) {
          self.chatContext = data.context;
        }
        update(function () {
          return {
            content: String(data.response || ''),
            streaming: false,
            images: Array.isArray(data.images) ? data.images : [],
            terms: Array.isArray(data.terms) ? data.terms : [],
            followOns: Array.isArray(data.followOns) ? data.followOns : []
          };
        });
      } else if (name === 'error') {
        done = true;
        finish(String(data.message || 'The chat service reported an error.'));
      }
    });

    this.controller = typeof AbortController === 'function' ? new AbortController() : undefined;
    fetch(chatBaseUrl(window) + '/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: this.controller ? this.controller.signal : undefined,
      body: JSON.stringify({
        messages: transcriptOf(outgoing),
        scene: sceneForChat(scene),
        context: this.chatContext,
        focus: focus && focus.id && focus.query_type ? { id: focus.id, query_type: focus.query_type } : undefined
      })
    }).then(function (response) {
      if (!response.ok) {
        throw new Error('HTTP ' + response.status);
      }
      if (!response.body || typeof response.body.getReader !== 'function') {
        return response.text().then(feed);
      }
      var reader = response.body.getReader();
      var decoder = new TextDecoder();
      var pump = function () {
        return reader.read().then(function (part) {
          if (part.done) {
            feed(decoder.decode() + '\n');
            return undefined;
          }
          feed(decoder.decode(part.value, { stream: true }));
          return pump();
        });
      };
      return pump();
    }).then(function () {
      if (self.state.busy) {
        finish(done ? undefined : 'The answer ended early. Please try again.');
      }
    }).catch(function (error) {
      if (error && error.name === 'AbortError') {
        finish();
      } else {
        finish('The chat service could not be reached. Please try again in a moment.');
      }
    });
  }

  renderInline (text, keyPrefix) {
    var self = this;
    return parseInline(text).map(function (token, index) {
      var key = keyPrefix + '-' + index;
      if (token.type === 'bold') {
        return <strong key={key}>{token.text}</strong>;
      }
      if (token.type === 'code') {
        return <code key={key} style={STYLES.code}>{token.text}</code>;
      }
      if (token.type === 'link') {
        var id = vfbIdFromUrl(token.href);
        if (id !== undefined) {
          return (<button key={key} type="button" style={STYLES.termLink} title="Open in the viewer"
            onClick={() => self.openTerm(id, token.text)}>{token.text}</button>);
        }
        var ask = chatQueryFromUrl(token.href);
        if (ask !== undefined) {
          return (<button key={key} type="button" style={STYLES.askLink} title="Ask this"
            onClick={() => self.send(ask)}>{token.text}</button>);
        }
        return <a key={key} href={token.href} title={token.title} target="_blank" rel="noopener noreferrer" style={STYLES.link}>{token.text}</a>;
      }
      return <React.Fragment key={key}>{token.text}</React.Fragment>;
    });
  }

  renderBlocks (content, messageId) {
    var self = this;
    return parseBlocks(content).map(function (block, index) {
      var key = messageId + '-b' + index;
      if (block.type === 'heading') {
        return <div key={key} style={STYLES.heading}>{self.renderInline(block.text, key)}</div>;
      }
      if (block.type === 'list') {
        return (<ul key={key} style={STYLES.list}>
          {block.items.map((item, i) => <li key={key + '-' + i}>{self.renderInline(item, key + '-' + i)}</li>)}
        </ul>);
      }
      if (block.type === 'table') {
        return (<div key={key} style={STYLES.tableWrap}>
          <table style={STYLES.table}>
            <thead>
              <tr>{block.header.map((cell, c) => <th key={key + '-h' + c} style={STYLES.th}>{self.renderInline(cell, key + '-h' + c)}</th>)}</tr>
            </thead>
            <tbody>
              {block.rows.map((row, r) => (
                <tr key={key + '-r' + r}>
                  {row.map((cell, c) => <td key={key + '-r' + r + '-' + c} style={STYLES.td}>{self.renderInline(cell, key + '-r' + r + '-' + c)}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>);
      }
      return <p key={key} style={STYLES.paragraph}>{self.renderInline(block.text, key)}</p>;
    });
  }

  renderAssistant (message) {
    var self = this;
    var terms = (message.terms || []).filter(term => term && term.id && term.name).slice(0, MAX_TERM_CHIPS);
    var images = (message.images || []).filter(image => image && image.id && image.thumbnail);
    var followOns = (message.followOns || []).filter(chip => chip && chip.label);
    return (<div key={message.id} style={STYLES.assistant}>
      {this.renderBlocks(message.content, message.id)}
      {images.length > 0 && (
        <div style={STYLES.thumbs}>
          {images.map((image, i) => (
            <button key={message.id + '-i' + i} type="button" style={STYLES.thumbButton} title={'Add to scene: ' + (image.label || image.id)}
              onClick={() => self.openTerm(image.id, image.label)}>
              <img src={image.thumbnail} alt={image.label || image.id} style={STYLES.thumb} />
            </button>
          ))}
        </div>
      )}
      {terms.length > 0 && (
        <div>
          <div style={STYLES.label}>Open in the viewer</div>
          <div style={STYLES.chips}>
            {terms.map((term, i) => (
              <button key={message.id + '-t' + i} type="button" style={STYLES.termChip} onClick={() => self.openTerm(term.id, term.name)}>{term.name}</button>
            ))}
          </div>
        </div>
      )}
      {!message.streaming && followOns.length > 0 && (
        <div>
          <div style={STYLES.label}>Ask next</div>
          <div style={STYLES.chips}>
            {followOns.map(function (chip, i) {
              var key = message.id + '-f' + i;
              if (chip.kind === 'vfb') {
                var id = vfbIdFromUrl(chip.url);
                if (id === undefined) {
                  return null;
                }
                return <button key={key} type="button" style={STYLES.termChip} onClick={() => self.openTerm(id, chip.label)}>{chip.label}</button>;
              }
              return (<button key={key} type="button" style={STYLES.chip} disabled={self.state.busy}
                onClick={() => self.send(chip.query || chip.label, chip.id && chip.query_type ? { id: chip.id, query_type: chip.query_type } : undefined)}>{chip.label}</button>);
            })}
          </div>
        </div>
      )}
    </div>);
  }

  render () {
    var self = this;
    var base = chatBaseUrl(window);
    return (
      <div id="vfbChat" style={STYLES.root}>
        <div ref={this.logRef} style={STYLES.log} aria-live="polite">
          {this.state.messages.length === 0 && (
            <div style={STYLES.intro}>
              Ask about Drosophila neuroanatomy, or about what is loaded in this scene. Terms in an answer open in the viewer when you click them.
            </div>
          )}
          {this.state.messages.map(function (message) {
            if (message.role === 'user') {
              return <div key={message.id} style={STYLES.user}>{message.content}</div>;
            }
            if (message.role === 'error') {
              return <div key={message.id} style={STYLES.error} role="alert">{message.content}</div>;
            }
            if (message.role === 'note') {
              return <div key={message.id} style={STYLES.note}>{message.content}</div>;
            }
            return self.renderAssistant(message);
          })}
          {this.state.busy && this.state.steps.length > 0 && (
            <div style={STYLES.progress} role="status">
              {this.state.steps.map(function (step, index) {
                var last = index === self.state.steps.length - 1;
                return (<div key={'step' + index} style={last ? STYLES.stepNow : STYLES.stepDone}>
                  {last ? step + '… ' + self.state.elapsed + ' s' : step}
                </div>);
              })}
              <div style={STYLES.hint}>Answers are built from live VFB queries and can take a minute or more.</div>
            </div>
          )}
        </div>
        <form style={STYLES.form} onSubmit={this.onSubmit}>
          <textarea id="vfbChatInput" rows={2} style={STYLES.input} aria-label="Ask a question" placeholder="Ask a question"
            value={this.state.input} onChange={event => this.setState({ input: event.target.value })} onKeyDown={this.onKeyDown}
            onKeyUp={event => event.stopPropagation()} onKeyPress={event => event.stopPropagation()} />
          {this.state.busy
            ? <button type="button" style={STYLES.stop} onClick={this.stop}>Stop</button>
            : <button type="submit" style={STYLES.send}>Send</button>}
        </form>
        <div style={STYLES.notice}>
          Answers are written by an AI model from VFB data and can be wrong or incomplete. Your question and the ids in this scene are sent to the VFB chat service.{' '}
          <a href={base + '/privacy'} target="_blank" rel="noopener noreferrer" style={STYLES.link}>Privacy</a>{' · '}
          <a href={base + '/terms'} target="_blank" rel="noopener noreferrer" style={STYLES.link}>Terms</a>
        </div>
      </div>
    );
  }
}
