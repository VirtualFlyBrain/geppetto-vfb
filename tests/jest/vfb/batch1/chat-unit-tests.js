/**
 * The parts of the Chat tab and the scene bridge that need no browser. The
 * answer in fixtures/chat-answer.json is a real one from the chat service:
 * hand-written markdown had missed both titled links and links inside bold.
 */
import { chatBaseUrl, sceneForChat, createSseParser, vfbIdFromUrl, vfbQueryFromUrl, chatQueryFromUrl, safeHref, parseInline, parseBlocks, transcriptOf, sortRows, wrapLabel, layoutGraph, formatCell, MAX_SCENE_IDS } from '../../../../components/interface/VFBChat/chatClient';
import { parseSceneCommand, aboutSubject, hasLinkingWord, nameContains, quickQuery, mergeResults, isQuestion, pickExactTerm, pickNamedTerm, imagesForTemplate, regionTerms, suggestedQueries, asksForScene, asksForSelection, mentionsSelection, pointsAtSeveral, itemsNamed, sceneItems } from '../../../../components/interface/VFBChat/sceneIntent';
import { createSceneBridge, validateSceneActions, MAX_ADD_PER_CHANGESET } from '../../../../components/interface/utils/sceneBridge';

const answer = require('../fixtures/chat-answer.json');

const TEMPLATE = 'VFB_00101567';
const MEDULLA = 'VFB_00102107';

const flatten = tokens => tokens.reduce((all, token) => all.concat(token.children ? flatten(token.children) : [token]), []);

describe('Rendering an answer', () => {
	it('leaves no raw link markdown in a real answer', () => {
		const texts = [];
		parseBlocks(answer.response).forEach(block => (block.items || [block.text]).forEach(text => texts.push(text)));
		const tokens = flatten(texts.reduce((all, text) => all.concat(parseInline(text)), []));
		expect(tokens.filter(token => token.type === 'link').length).toBeGreaterThan(8);
		expect(tokens.filter(token => token.type !== 'link' && token.text.includes(']('))).toEqual([]);
	});

	it('renders links with a title, links in bold, and nothing executable', () => {
		const link = parseInline('[medulla](https://www.virtualflybrain.org/reports/FBbt_00003748 "Open medulla")')[0];
		expect(link).toMatchObject({ type: 'link', text: 'medulla', title: 'Open medulla' });
		expect(parseInline('**[x](https://a.b/c "t")**')[0].children[0].type).toBe('link');
		expect(parseInline('[bad](javascript:alert(1))')[0].type).toBe('text');
		expect(safeHref('javascript:alert(1)')).toBeUndefined();
	});

	it('recognises terms, queries and further questions by their link', () => {
		expect(vfbIdFromUrl('https://www.virtualflybrain.org/reports/FBbt_00003748')).toBe('FBbt_00003748');
		expect(vfbIdFromUrl('https://virtualflybrain.org.evil.com/reports/FBbt_00003748')).toBeUndefined();
		expect(vfbQueryFromUrl('https://v3.virtualflybrain.org/org.geppetto.frontend/geppetto?q=FBbt_00003748,PartsOf')).toEqual({ id: 'FBbt_00003748', query: 'PartsOf' });
		expect(vfbQueryFromUrl('https://v3.virtualflybrain.org/org.geppetto.frontend/geppetto?q=FBbt_1,A;FBbt_2,B')).toBeUndefined();
		expect(chatQueryFromUrl('https://chat.virtualflybrain.org?query=a%20b%3F')).toBe('a b?');
	});

	it('sorts result rows and lays out the graph of a real answer', () => {
		const rows = answer.tables[0].rows;
		const byWeight = sortRows(rows, 'totalWeight', false).map(row => row.cells.totalWeight);
		expect(byWeight).toEqual(byWeight.slice().sort((a, b) => a - b));
		expect(sortRows([{ cells: {} }, { cells: { n: 2 } }], 'n', true)[0].cells.n).toBe(2);
		const layout = layoutGraph(answer.graphs[0]);
		expect(layout.nodes.length).toBe(answer.graphs[0].nodes.length);
		expect(layout.edges.length).toBeGreaterThan(0);
		expect(layoutGraph({ nodes: [{ id: 'a' }], edges: [{ source: 'a', target: 'missing' }] }).edges).toEqual([]);
		expect(wrapLabel('adult antennal lobe projection neuron DA1 lPN', 12, 2)).toHaveLength(2);
		expect(formatCell(undefined)).toBe('–');
	});
});

describe('Talking to the service', () => {
	it('reads an event stream however it is cut up', () => {
		const events = [];
		const feed = createSseParser((name, data) => events.push([name, data]));
		'event: status\ndata: {"message":"Thinking"}\n\nevent: delta\r\ndata: {"text":"Hi"}\r\n\ndata: broken\n\n'.split('').forEach(feed);
		expect(events).toEqual([['status', { message: 'Thinking' }], ['delta', { text: 'Hi' }]]);
	});

	it('sends ids only, and never the template as a selection', () => {
		const scene = sceneForChat({ template: TEMPLATE, focus: MEDULLA, selected: [TEMPLATE, MEDULLA], loaded: [{ id: MEDULLA }, { id: TEMPLATE }, { id: 'not an id' }, { id: 'FBbt_1', hasGeometry: false }] });
		expect(scene).toMatchObject({ i: TEMPLATE + ',' + MEDULLA, id: MEDULLA, selected: [MEDULLA] });
		expect(sceneForChat({ template: TEMPLATE, loaded: Array.from({ length: 200 }, (_, i) => ({ id: 'VFB_' + i })) }).loaded).toHaveLength(MAX_SCENE_IDS + 1);
	});

	it('leaves out what was answered in the viewer', () => {
		expect(transcriptOf([
			{ role: 'user', content: 'show the medulla', local: true }, { role: 'proposal', content: 'x', local: true },
			{ role: 'user', content: 'What is ME?', sent: 'What is VFB_1?' }, { role: 'assistant', content: 'a' }
		])).toEqual([{ role: 'user', content: 'What is VFB_1?' }, { role: 'assistant', content: 'a' }]);
	});

	it('only accepts a web address as the service', () => {
		expect(chatBaseUrl({ vfbChatUrl: 'javascript:alert(1)' })).toBe('https://chat.virtualflybrain.org');
	});
});

describe('Reading what was typed', () => {
	it.each([
		['show the medulla', 'show', 'medulla'], ['Please add the mushroom body to the scene.', 'show', 'mushroom body'],
		['hide the medulla', 'hide', 'medulla'], ['remove ME from my scene', 'remove', 'ME']
	])('%s is a command', (text, op, subject) => {
		expect(parseSceneCommand(text)).toEqual({ op: op, subject: subject });
	});

	it('tells questions from term names', () => {
		['medulla', 'DA1 lPN', 'adult neuron', 'lateral horn'].forEach(text => expect(isQuestion(text)).toBe(false));
		['what does DA1 lPN connect to', 'medulla?', 'show the medulla'].forEach(text => expect(isQuestion(text)).toBe(true));
	});

	it('finds what a question about one thing is about', () => {
		[['what is the medulla?', 'medulla'], ["What's the lateral horn", 'lateral horn'], ['where is the medulla located?', 'medulla'], ['Tell me about DA1 lPN', 'DA1 lPN'],
			['what does the medulla look like?', 'medulla'], ['describe the fan-shaped body', 'fan-shaped body']].forEach(([text, subject]) => expect(aboutSubject(text)).toBe(subject));
		['which neurons are in the medulla?', 'medulla', 'compare LC12 and LC13'].forEach(text => expect(aboutSubject(text)).toBeUndefined());
		expect(parseSceneCommand('show me where the medulla is')).toEqual({ op: 'show', subject: 'medulla' });
		expect(parseSceneCommand('show me an image of the medulla')).toEqual({ op: 'show', subject: 'medulla' });
	});

	it('knows words that ask from words in a name', () => {
		['neurons in medulla', 'DA1 lPN partners', 'inputs to medulla', 'LC14 to medulla'].forEach(text => expect(hasLinkingWord(text)).toBe(true));
		['lateral horn', 'neurons in', 'mushroom body output neuron', 'Ito et al 2014', 'medulla'].forEach(text => expect(hasLinkingWord(text)).toBe(false));
		expect(nameContains('LC14 to medulla (adult contralateral medulla LC14 neuron)', 'lc14 to med')).toBe(true);
		expect(nameContains('larval s-LNv Pdf neuron (FBbt_1)', 'neurons in medulla')).toBe(false);
		const docs = [{ short_form: 'FBbt_1', label: 'neuron' }, { short_form: 'FBbt_2', label: 'lobula' }];
		expect(pickNamedTerm(docs, 'neurons in the lobula').short_form).toBe('FBbt_2');
		expect(pickNamedTerm(docs, 'what is a neuron').short_form).toBe('FBbt_1');
	});

	it('searches quickly by the start of words, and adds later results below', () => {
		expect(quickQuery('fan-sha')).toBe('(fan OR fan*) AND (sha OR sha*)');
		expect(quickQuery(' LC12 (FlyEM-HB:1)')).toBe('(LC12 OR LC12*) AND (FlyEM OR FlyEM*) AND (HB OR HB*) AND (1 OR 1*)');
		expect(quickQuery('?!')).toBe('');
		const row = (id, label) => ({ short_form: id, label: label });
		expect(mergeResults([row('b', 'B'), row('a', 'A')], [row('a', 'A'), row('a', 'Alias (A)'), row('c', 'C')]).map(item => item.label)).toEqual(['B', 'A', 'Alias (A)', 'C']);
	});

	it('recognises questions about the scene', () => {
		['what is in my scene?', "What's on the canvas", 'what is loaded', 'what am I looking at?'].forEach(text => expect(asksForScene(text)).toBe(true));
		['what is in the medulla?', 'what is a scene'].forEach(text => expect(asksForScene(text)).toBe(false));
		expect(asksForSelection('what is selected?')).toBe(true);
		expect(mentionsSelection('What does the selected neuron connect to?')).toBe(true);
		expect(mentionsSelection('How are neurons selected for imaging?')).toBe(false);
		expect(pointsAtSeveral('Compare the selected neurons')).toBe(true);
		expect(pointsAtSeveral('Which neurons are in the medulla?')).toBe(false);
	});

	it('matches a term by its exact name, or whole within a question', () => {
		const docs = [
			{ short_form: 'FBbt_1', label: 'medulla layer M2', synonym: ['layer 2'] },
			{ short_form: 'FBbt_00003748', label: 'medulla', synonym: ['ME', 'optic medulla'] },
			{ short_form: 'FBbt_00067363', label: 'adult antennal lobe projection neuron DA1 lPN', synonym: ['DA1 lPN'] }
		];
		expect(pickExactTerm(docs, 'Medulla').short_form).toBe('FBbt_00003748');
		expect(pickExactTerm(docs, 'medulla neurons')).toBeUndefined();
		expect(pickNamedTerm(docs, 'what does DA1 lPN connect to?').short_form).toBe('FBbt_00067363');
		expect(pickNamedTerm(docs, 'tell me about flies')).toBeUndefined();
	});

	it('knows the regions of the open template by their everyday name', () => {
		const regions = regionTerms({ Id: TEMPLATE, Domains: { 0: { id: TEMPLATE, type_id: 'FBbt_00003624', type_label: 'adult brain' }, 9: { id: 'VFB_9', type_id: 'FBbt_00007053', type_label: 'adult lateral horn' } } });
		expect(regions).toHaveLength(1);
		expect(pickExactTerm(regions, 'lateral horn').short_form).toBe('FBbt_00007053');
	});

	it('puts the painted region of the open template first', () => {
		const info = { Id: 'FBbt_00003748', IsClass: true, Examples: { [TEMPLATE]: [{ id: 'VFB_9', label: 'ME_R' }, { id: MEDULLA, label: 'ME' }], VFB_00017894: [{ id: 'VFB_8' }] } };
		const template = { Domains: { 0: { id: TEMPLATE, type_id: 'FBbt_00003624' }, 3: { id: MEDULLA, label: 'ME', type_id: 'FBbt_00003748' } } };
		const found = imagesForTemplate(info, template, TEMPLATE);
		expect(found.images.map(image => image.id)).toEqual([MEDULLA, 'VFB_9']);
		expect(found.otherTemplates).toEqual(['VFB_00017894']);
		expect(imagesForTemplate({ Id: 'VFB_9', IsIndividual: true, Images: { VFB_00017894: [{ id: 'VFB_9' }] } }, template, TEMPLATE).images).toEqual([]);
	});

	it('offers the query that fits the direction asked about', () => {
		const info = { Id: 'FBbt_00003748', Queries: [
			{ query: 'NeuronsPartHere', label: 'Neurons with some part in medulla', count: 471 },
			{ query: 'NeuronsPresynapticHere', label: 'Neurons with presynaptic terminals in medulla', count: 262 },
			{ query: 'NeuronsPostsynapticHere', label: 'Neurons with postsynaptic terminals in medulla', count: 333 },
			{ query: 'Empty', label: 'Nothing', count: 0 }
		] };
		expect(suggestedQueries(info, 'Which neurons receive output from the medulla?')[0].query).toBe('NeuronsPostsynapticHere');
		expect(suggestedQueries(info, 'Which neurons provide input to the medulla?')[0].query).toBe('NeuronsPresynapticHere');
		expect(suggestedQueries(info, 'medulla').some(query => query.query === 'Empty')).toBe(false);
	});

	it('finds scene items by name, by what they were added for, or by selection', () => {
		const snapshot = { loaded: [{ id: TEMPLATE, name: 'JRC2018Unisex', template: true, selected: true }, { id: MEDULLA, name: 'ME on JRC2018Unisex adult brain', selected: true }, { id: 'FBbt_1', name: 'medulla', hasGeometry: false }] };
		expect(sceneItems(snapshot, true).map(item => item.id)).toEqual([MEDULLA]);
		expect(itemsNamed(snapshot, 'medulla', { [MEDULLA]: 'medulla' }).map(item => item.id)).toEqual([MEDULLA]);
		expect(itemsNamed(snapshot, 'it').map(item => item.id)).toEqual([MEDULLA]);
		expect(itemsNamed(snapshot, 'lobula')).toEqual([]);
	});
});

describe('Scene bridge', () => {
	const makeScene = () => {
		const scene = [];
		let focus = TEMPLATE;
		const add = id => {
			const state = { selected: false, visible: true, colour: '#00ff00' };
			scene.push({
				getId: () => id, getName: () => id, isSelected: () => state.selected, select: () => {
					state.selected = true;
				}, deselect: () => {
					state.selected = false;
				}, isVisible: () => state.visible, show: () => {
					state.visible = true;
				}, hide: () => {
					state.visible = false;
				}, getColor: () => state.colour, setColor: colour => {
					state.colour = colour;
				}, delete () {
					scene.splice(scene.indexOf(this), 1);
				}
			});
		};
		add(TEMPLATE);
		return createSceneBridge({
			listInstances: () => scene.slice(), getInstance: id => scene.find(item => item.getId() === id),
			sceneController: { isVisible: items => items[0].isVisible(), deselectAll: () => scene.forEach(item => item.deselect()), zoomTo: () => undefined },
			addIds: ids => ids.forEach(add), setFocus: id => {
				focus = id;
			}, showTab: () => undefined, templateId: () => TEMPLATE, pendingIds: () => [], focusId: () => focus, refreshStack: () => undefined
		});
	};
	const ids = bridge => bridge.snapshot().loaded.map(item => item.id);

	it('rejects a whole list when one action is bad', () => {
		const bridge = makeScene();
		[{ op: 'eval', ids: ['VFB_1'] }, { op: 'add', ids: ['VFB_1; alert(1)'] }, { op: 'colour', ids: [TEMPLATE], colour: 'red' }, { op: 'tab', tab: 'nope' }].forEach(bad => {
			expect(bridge.apply([{ op: 'add', ids: [MEDULLA] }, bad]).ok).toBe(false);
		});
		expect(ids(bridge)).toEqual([TEMPLATE]);
		expect(validateSceneActions([{ op: 'add', ids: Array.from({ length: MAX_ADD_PER_CHANGESET + 1 }, (_, i) => 'VFB_' + i) }]).ok).toBe(false);
	});

	it('undoes exactly what a change set changed', () => {
		const bridge = makeScene();
		bridge.apply([{ op: 'add', ids: [MEDULLA] }]);
		const second = bridge.apply([{ op: 'add', ids: [MEDULLA, 'VFB_2'] }, { op: 'colour', ids: [MEDULLA], colour: '#ff0000' }, { op: 'focus', id: 'VFB_2' }, { op: 'hide', ids: [MEDULLA] }]);
		expect(bridge.undo(second.changeSet).ok).toBe(true);
		const snapshot = bridge.snapshot();
		expect(ids(bridge)).toEqual([TEMPLATE, MEDULLA]);
		expect(snapshot.loaded[1]).toMatchObject({ colour: '#00ff00', visible: true });
		expect(snapshot.focus).toBe(TEMPLATE);
		expect(bridge.undo(second.changeSet).ok).toBe(false);
	});

	it('never removes the template', () => {
		const bridge = makeScene();
		bridge.apply([{ op: 'remove', ids: [TEMPLATE] }]);
		expect(ids(bridge)).toEqual([TEMPLATE]);
	});
});
