import React, { Component } from 'react';
import { chatBaseUrl } from './chatClient';
import { chatStore } from './chatStore';
import ChatMessage, { Progress } from './ChatMessage';
import STYLES from './chatStyles';

/*
 * Chat tab: ask VFB questions, and drive the scene, from inside the viewer.
 * The conversation lives in chatStore, so closing this tab does not lose it.
 */
export default class VFBChat extends Component {

  constructor (props) {
    super(props);
    this.store = chatStore();
    this.state = { chat: this.store.getState(), input: '' };
    this.logRef = React.createRef();
    this.onSubmit = this.onSubmit.bind(this);
    this.onKeyDown = this.onKeyDown.bind(this);
  }

  componentDidMount () {
    this.unsubscribe = this.store.subscribe(() => this.setState({ chat: this.store.getState() }));
    this.scrollToEnd();
  }

  componentDidUpdate (prevProps, prevState) {
    if (prevState.chat.messages.length !== this.state.chat.messages.length || prevState.chat.steps !== this.state.chat.steps
      || (this.state.chat.busy && prevState.chat.messages !== this.state.chat.messages)) {
      this.scrollToEnd();
    }
  }

  componentWillUnmount () {
    this.unsubscribe();
  }

  // FlexLayout calls this on the other panels; nothing to recompute here.
  resize () { }

  scrollToEnd () {
    if (this.logRef.current) {
      this.logRef.current.scrollTop = this.logRef.current.scrollHeight;
    }
  }

  send () {
    if (this.state.input.trim() !== '' && !this.state.chat.busy) {
      this.store.say(this.state.input);
      this.setState({ input: '' });
    }
  }

  onSubmit (event) {
    event.preventDefault();
    this.send();
  }

  onKeyDown (event) {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      this.send();
    }
    // Keep the viewer's keyboard shortcuts from firing while typing.
    event.stopPropagation();
  }

  render () {
    var chat = this.state.chat;
    var base = chatBaseUrl(window);
    return (
      <div id="vfbChat" style={STYLES.root}>
        <div ref={this.logRef} style={STYLES.log} aria-live="polite">
          {chat.messages.length === 0 && (
            <div style={STYLES.intro}>
              Ask about Drosophila neuroanatomy or about this scene. You can also say what to do, for example
              {' '}<button type="button" style={STYLES.termLink} onClick={() => this.store.say('show the medulla')}>show the medulla</button>,
              {' '}hide it, or undo.
            </div>
          )}
          {chat.messages.map(message => <ChatMessage key={message.id} message={message} busy={chat.busy} />)}
          {chat.busy && <Progress steps={chat.steps} elapsed={chat.elapsed} />}
        </div>
        <form style={STYLES.form} onSubmit={this.onSubmit}>
          <textarea id="vfbChatInput" rows={2} style={STYLES.input} aria-label="Ask a question" placeholder="Ask a question, or say what to show"
            value={this.state.input} onChange={event => this.setState({ input: event.target.value })} onKeyDown={this.onKeyDown}
            onKeyUp={event => event.stopPropagation()} onKeyPress={event => event.stopPropagation()} />
          {chat.busy
            ? <button type="button" style={STYLES.stop} onClick={() => this.store.stop()}>Stop</button>
            : <button type="submit" style={STYLES.send}>Send</button>}
        </form>
        <div style={STYLES.notice}>
          Answers are written by an AI model from VFB data and can be wrong or incomplete. Your question and the ids in this scene are sent to the VFB chat service.{' '}
          <a href={base + '/privacy'} target="_blank" rel="noopener noreferrer" style={STYLES.link}>Privacy</a>{' · '}
          <a href={base + '/terms'} target="_blank" rel="noopener noreferrer" style={STYLES.link}>Terms</a>
          {chat.messages.length > 0 && !chat.busy && <span>{' · '}<button type="button" style={STYLES.clear} onClick={() => this.store.clear()}>Clear conversation</button></span>}
        </div>
      </div>
    );
  }
}
