import React, { Component } from 'react';
import { createPortal } from 'react-dom';
import { getResultsSOLR } from '@geppettoengine/geppetto-ui/search/datasources/SOLRclient';
import { isQuestion, parseSceneCommand, suggestedQueries } from './sceneIntent';
import { findExactTerm, findNamedTerm, termInfo } from './vfbLookup';
import { chatBaseUrl, formatCell } from './chatClient';
import { chatStore } from './chatStore';
import ChatMessage, { Progress } from './ChatMessage';
import STYLES from './chatStyles';

/*
 * What the search box adds when the text reads as a question: queries VFB can
 * run for the term it names, and an answer from the chat service. The normal
 * results stay below. Typing the name of a term changes nothing.
 *
 * geppetto-ui's Search has no slot for this, so the panel is drawn into its
 * container, which also keeps its click-outside handler from closing it. The
 * search calls getResults for every keystroke; that is how this hears the text.
 */
const PAUSE_MS = 400;
const RESULTS_GAP = 14;
const COMMAND_LABELS = { show: 'Show it', hide: 'Hide it', remove: 'Remove it', undo: 'Undo' };

export default class VFBSearchAssist extends Component {

  constructor (props) {
    super(props);
    this.store = chatStore();
    this.state = { text: '', term: undefined, queries: [], host: undefined, askedId: undefined, chat: this.store.getState() };
    this.request = 0;
    this.panelRef = React.createRef();
    this.getResults = this.getResults.bind(this);
    this.onKeyDown = this.onKeyDown.bind(this);
    // A click may open or close the filter list.
    this.afterClick = () => setTimeout(() => this.makeRoom(), 0);
  }

  componentDidMount () {
    this.unsubscribe = this.store.subscribe(() => this.setState({ chat: this.store.getState() }));
    // Capture: the search box's own handlers must not see an Enter that asks.
    document.addEventListener('keydown', this.onKeyDown, true);
    document.addEventListener('click', this.afterClick);
  }

  componentDidUpdate () {
    var open = this.isOpen();
    if (open && !this.wasOpen) {
      setTimeout(() => this.closeFilters(), 0);
    }
    this.wasOpen = open;
    this.makeRoom();
  }

  /*
   * The filter list starts open and would cover the panel. geppetto-ui keeps
   * that state to itself, so close it with its own button, which also opens it
   * again. Filters already set stay set.
   */
  closeFilters () {
    var filters = document.getElementById('paperFilters');
    var button = filters && filters.parentNode.querySelector('svg');
    if (button) {
      button.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    }
  }

  componentWillUnmount () {
    this.unsubscribe();
    clearTimeout(this.timer);
    document.removeEventListener('keydown', this.onKeyDown, true);
    document.removeEventListener('click', this.afterClick);
  }

  /* The normal results start below the panel, wherever it ends. */
  makeRoom () {
    var results = document.getElementById('paperResults');
    if (results !== null) {
      var panel = this.isOpen() ? this.panelRef.current : null;
      results.style.marginTop = panel ? panel.offsetHeight + RESULTS_GAP + 'px' : '';
      results.style.height = panel ? 'calc(80vh - ' + (panel.offsetHeight + 90) + 'px)' : '50%';
    }
    // Opened again by the user, the filter list floats over the right of the box.
    if (this.panelRef.current) {
      var filters = document.getElementById('paperFilters');
      var covered = filters === null ? 0 : this.panelRef.current.getBoundingClientRect().right - filters.getBoundingClientRect().left;
      this.panelRef.current.style.paddingRight = Math.max(14, covered + 10) + 'px';
    }
  }

  isOpen () {
    return this.state.host !== undefined && this.state.host.isConnected && isQuestion(this.state.text);
  }

  // A node of ours inside the search box, made again each time the box opens.
  hostNode () {
    if (this.state.host !== undefined && this.state.host.isConnected) {
      return this.state.host;
    }
    var input = document.getElementById('searchInput');
    var grid = input && input.closest('.MuiGrid-container');
    if (!grid || !grid.parentNode) {
      return undefined;
    }
    var host = document.createElement('div');
    host.style.cssText = 'position:absolute;top:62px;left:14%;width:70%;z-index:5;';
    grid.parentNode.appendChild(host);
    return host;
  }

  /*
   * The search box's data source. A question is searched for by the term it
   * names, because the whole sentence matches nothing; anything else goes
   * through untouched.
   */
  getResults (text, returnResults, sorter, queryNumber, configuration) {
    var search = value => getResultsSOLR(value, (status, data, ignored, number) => {
      returnResults(status, data, text, number);
      setTimeout(() => this.makeRoom(), 0);
    }, sorter, queryNumber, configuration);
    var request = ++this.request;
    clearTimeout(this.timer);
    var fresh = this.state.host === undefined || !this.state.host.isConnected;
    this.setState({ text: text, host: this.hostNode(), askedId: fresh ? undefined : this.state.askedId });
    if (!isQuestion(text)) {
      this.setState({ term: undefined, queries: [] });
      search(text);
      return;
    }
    this.timer = setTimeout(() => {
      var command = parseSceneCommand(text);
      (command && command.subject ? findExactTerm(command.subject, window.templateID).then(term => term || findNamedTerm(text, window.templateID)) : findNamedTerm(text, window.templateID)).catch(() => undefined).then(term => {
        if (request !== this.request) {
          return undefined;
        }
        search(term === undefined ? text.replace(/[?!]/g, '') : term.label);
        this.setState({ term: term, queries: [] });
        return term === undefined ? undefined : termInfo(term.short_form).then(info => {
          if (request === this.request) {
            this.setState({ queries: suggestedQueries(info, text, 4) });
          }
        }).catch(() => undefined);
      });
    }, PAUSE_MS);
  }

  onKeyDown (event) {
    if (event.key === 'Enter' && event.target && event.target.id === 'searchInput' && this.isOpen()) {
      event.preventDefault();
      event.stopPropagation();
      this.ask();
    }
  }

  ask () {
    if (this.state.chat.busy) {
      return;
    }
    this.store.say(this.state.text);
    var users = this.store.getState().messages.filter(message => message.role === 'user');
    this.setState({ askedId: users[users.length - 1].id });
  }

  run (query) {
    if (window.vfbRunQuery && window.vfbRunQuery(query.id, query.query) === true) {
      this.props.closeSearch();
    }
  }

  render () {
    if (!this.isOpen()) {
      return null;
    }
    var state = this.state;
    var chat = state.chat;
    var answers = state.askedId === undefined ? [] : chat.messages.filter(message => message.id > state.askedId);
    var asked = state.askedId !== undefined;
    var command = parseSceneCommand(state.text);
    return createPortal(
      <div id="vfbSearchAssist" ref={this.panelRef} style={STYLES.assist}>
        {state.queries.length > 0 && (<div>
          <div style={Object.assign({}, STYLES.label, { marginTop: 0 })}>Queries for {state.term.label}</div>
          <div style={STYLES.chips}>
            {state.queries.map(query => (<button key={query.query} type="button" style={STYLES.termChip} onClick={() => this.run(query)}>
              {query.label}{query.count > 0 ? ' (' + formatCell(query.count) + ')' : ''}
            </button>))}
          </div>
        </div>)}
        <div style={STYLES.buttons}>
          {!asked && <button type="button" style={STYLES.primary} disabled={chat.busy} onClick={() => this.ask()}>{command ? COMMAND_LABELS[command.op] : 'Answer with chat'}</button>}
          {!asked && <span style={STYLES.hint}>{chat.busy ? 'The chat is still answering your last question.' : 'or press Enter.'}{!command && <span> Answers are written by an AI model; your question and the ids in this scene are sent to the VFB chat service.{' '}
            <a href={chatBaseUrl(window) + '/privacy'} target="_blank" rel="noopener noreferrer" style={STYLES.link}>Privacy</a></span>}</span>}
          {asked && <button type="button" style={STYLES.secondary} onClick={() => this.props.openChat()}>Continue in the Chat tab</button>}
          {asked && !chat.busy && <button type="button" style={STYLES.secondary} onClick={() => this.setState({ askedId: undefined })}>Ask again</button>}
        </div>
        {asked && answers.map(message => <ChatMessage key={message.id} message={message} busy={chat.busy} />)}
        {asked && chat.busy && <Progress steps={chat.steps} elapsed={chat.elapsed} />}
      </div>, state.host);
  }
}
