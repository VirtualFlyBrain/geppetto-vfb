import { wait4selector, closeModalWindow } from '../utils';
import * as ST from '../selectors';

const answer = require('../fixtures/chat-answer.json');

const baseURL = process.env.url || 'http://localhost:8080/org.geppetto.frontend';
const PROJECT_URL = baseURL + "/geppetto?i=VFB_00101567";
const MEDULLA = 'VFB_00102107';

const say = async text => {
	await page.focus('#vfbChatInput');
	await page.keyboard.type(text);
	await page.keyboard.press('Enter');
};

const press = async label => page.evaluate(label => Array.from(document.querySelectorAll('#vfbChat button')).filter(button => button.innerText.trim() === label).pop().click(), label);

const waitForChat = async text => page.waitForFunction(text => document.getElementById('vfbChat').innerText.includes(text), { timeout: 60000 }, text);

const waitForItem = async (id, state) => page.waitForFunction((id, state) => {
	const item = window.vfbScene.snapshot().loaded.find(entry => entry.id === id);
	return state === 'gone' ? item === undefined : item !== undefined && item.visible === (state === 'visible');
}, { timeout: 120000 }, id, state);

const chooseMenu = async (menu, item) => {
	await page.evaluate(menu => document.getElementById(menu).click(), menu);
	await page.waitForFunction(item => Array.from(document.getElementsByClassName('menu-item-label')).some(e => e.innerText === item), { timeout: 20000 }, item);
	await page.evaluate(item => Array.from(document.getElementsByClassName('menu-item-label')).find(e => e.innerText === item).click(), item);
};

/**
 * The Chat tab against a real scene. VFB lookups are live; the chat service is
 * replaced by a recorded answer, so this neither waits for a model nor uses one.
 */
describe('VFB Chat Tab Tests', () => {
	beforeAll(async () => {
		jest.setTimeout(600000);
		await page.goto(PROJECT_URL);
		await wait4selector(page, ST.SPINNER_SELECTOR, { hidden: true, timeout: 120000 });
		closeModalWindow(page);
		await page.waitForFunction(() => window.vfbScene && window.vfbScene.snapshot().loaded.some(item => item.id === 'VFB_00101567' && item.hasGeometry), { timeout: 180000 });
		await page.evaluate(answer => {
			const realFetch = window.fetch;
			window.vfbChatRequests = [];
			window.fetch = function (url, options) {
				if (String(url).indexOf('/api/chat') === -1) {
					return realFetch.apply(window, arguments);
				}
				window.vfbChatRequests.push(JSON.parse(options.body));
				return Promise.resolve(new Response('event: status\ndata: {"message":"Thinking..."}\n\nevent: result\ndata: ' + JSON.stringify(answer) + '\n\n'));
			};
		}, answer);
	});

	it('opens from the Tools menu', async () => {
		await chooseMenu('Tools', 'Chat');
		await wait4selector(page, '#vfbChatInput', { visible: true, timeout: 30000 });
	}, 60000);

	it('opens the aligned image, not the class, for "show the medulla"', async () => {
		await say('show the medulla');
		await waitForItem(MEDULLA, 'visible');
		await waitForChat('aligned to JRC2018U.');
		expect(await page.evaluate(() => window.vfbScene.snapshot().loaded.some(item => item.id === 'FBbt_00003748'))).toBe(false);
	}, 240000);

	it('hides it, and undoes changes from the History menu', async () => {
		await say('hide the medulla');
		await waitForItem(MEDULLA, 'hidden');
		await chooseMenu('History', 'Undo: hide medulla');
		await waitForItem(MEDULLA, 'visible');
		await say('undo');
		await waitForItem(MEDULLA, 'gone');
		expect(await page.evaluate(() => window.vfbChatRequests.length)).toBe(0);
	}, 240000);

	it('renders an answer with its table and sources, and no raw markdown', async () => {
		await say('What are the strongest downstream partners of DA1 lPN?');
		await waitForChat('Sources:');
		const text = await page.evaluate(() => document.getElementById('vfbChat').innerText);
		expect(text).toContain('Synapses per connected pair');
		expect(text).not.toContain('](');
		expect(await page.evaluate(() => window.vfbChatRequests[0].messages.length)).toBe(1);
	}, 60000);

	it('opens the image of the term a question is about, while the service answers', async () => {
		await say('Where is the medulla?');
		await waitForItem(MEDULLA, 'visible');
		expect(await page.evaluate(() => window.vfbChatRequests.length)).toBe(2);
		await press('Undo');
		await waitForItem(MEDULLA, 'gone');
	}, 240000);

	it('takes several things in one command, and changes only the scene', async () => {
		const asked = await page.evaluate(() => window.vfbChatRequests.length);
		await say('show the medulla and the lobula');
		await waitForItem(MEDULLA, 'visible');
		await waitForChat('Added LO on JRC2018Unisex');
		await say('hide the medulla and make the lobula red');
		await waitForItem(MEDULLA, 'hidden');
		await waitForChat('Recoloured');
		await say('clear the scene');
		await waitForItem(MEDULLA, 'gone');
		expect(await page.evaluate(() => window.vfbChatRequests.length)).toBe(asked);
	}, 240000);

	it('keeps the conversation when the tab is closed and opened again', async () => {
		await page.evaluate(() => Array.from(document.getElementsByClassName('flexlayout__tab_button')).find(tab => tab.innerText.trim() === 'Chat')
			.querySelector('.flexlayout__tab_button_trailing').click());
		await page.waitForFunction(() => document.getElementById('vfbChat') === null, { timeout: 10000 });
		await chooseMenu('Tools', 'Chat');
		await waitForChat('Sources:');
	}, 60000);

	it('offers queries and an answer in the search box for a question, not for a name', async () => {
		await page.evaluate(() => document.querySelector('i.fa-search').click());
		await wait4selector(page, ST.SPOT_LIGHT_SELECTOR, { visible: true, timeout: 10000 });
		await page.focus(ST.SPOT_LIGHT_SEARCH_INPUT_SELECTOR);
		await page.keyboard.type('medulla');
		await wait4selector(page, '.searchResult', { visible: true, timeout: 60000 });
		expect(await page.evaluate(() => document.getElementById('vfbSearchAssist'))).toBeNull();
		expect(await page.evaluate(() => document.getElementById('paperFilters') !== null)).toBe(true);
		await page.keyboard.type(' receives input from which neurons?');
		await page.waitForFunction(() => (document.getElementById('vfbSearchAssist') || { innerText: '' }).innerText.toLowerCase().includes('queries for medulla'), { timeout: 60000 });
		// The filter list would cover the panel: closed, but its button still opens it.
		await page.waitForFunction(() => document.getElementById('paperFilters') === null, { timeout: 5000 });
		await page.waitForFunction(() => document.getElementsByClassName('searchResult').length > 0 && document.getElementsByClassName('searchResult')[0].innerText.startsWith('medulla (FBbt_00003748)'), { timeout: 60000 });
	}, 180000);

	it('shows what a misspelt name was meant to be', async () => {
		await page.click(ST.SPOT_LIGHT_SEARCH_INPUT_SELECTOR, { clickCount: 3 });
		await page.keyboard.press('Backspace');
		await page.keyboard.type('elipsoid body');
		await page.waitForFunction(() => (document.getElementById('vfbSearchAssist') || { innerText: '' }).innerText.toLowerCase().includes('queries for ellipsoid body'), { timeout: 60000 });
	}, 90000);

	it('reads several words that match nothing as a question, but not several that do', async () => {
		const search = async text => {
			await page.click(ST.SPOT_LIGHT_SEARCH_INPUT_SELECTOR, { clickCount: 3 });
			await page.keyboard.press('Backspace');
			await page.keyboard.type(text);
		};
		await search('lateral horn');
		await page.waitForFunction(() => Array.from(document.getElementsByClassName('searchResult')).some(result => result.innerText.includes('lateral horn')), { timeout: 60000 });
		expect(await page.evaluate(() => document.getElementById('vfbSearchAssist'))).toBeNull();
		await search('LC14 to medulla');
		await page.waitForFunction(() => Array.from(document.getElementsByClassName('searchResult')).some(result => result.innerText.includes('LC14 to medulla')), { timeout: 60000 });
		expect(await page.evaluate(() => document.getElementById('vfbSearchAssist'))).toBeNull();
		// One loose match in VFB, but no name with the phrase in it.
		await search('neurons in medulla');
		await page.waitForFunction(() => (document.getElementById('vfbSearchAssist') || { innerText: '' }).innerText.toLowerCase().includes('queries for medulla'), { timeout: 60000 });
		await search('lateral horn');
		await page.waitForFunction(() => document.getElementById('vfbSearchAssist') === null, { timeout: 60000 });
		// Only the full search looks inside words, so this turns back into a name.
		await search('ortex of lateral horn');
		await page.waitForFunction(() => document.getElementById('vfbSearchAssist') === null && Array.from(document.getElementsByClassName('searchResult')).some(result => result.innerText.includes('cortex of lateral horn')), { timeout: 60000 });
		await search('medulla downstream partners');
		await page.waitForFunction(() => (document.getElementById('vfbSearchAssist') || { innerText: '' }).innerText.toLowerCase().includes('queries for medulla'), { timeout: 60000 });
		await page.waitForFunction(() => document.getElementsByClassName('searchResult').length > 0, { timeout: 60000 });
	}, 180000);

	it('searches once per pause in the typing, not once per letter', async () => {
		await page.click(ST.SPOT_LIGHT_SEARCH_INPUT_SELECTOR, { clickCount: 3 });
		await page.keyboard.press('Backspace');
		await page.waitForFunction(() => document.getElementsByClassName('searchResult').length === 0, { timeout: 5000 });
		const requests = [];
		const count = request => request.method() === 'GET' && request.url().includes('/solr/ontology/select') && requests.push(request.url());
		page.on('request', count);
		await page.keyboard.type('fan-shaped body', { delay: 40 });
		await page.waitForFunction(() => Array.from(document.getElementsByClassName('searchResult')).some(result => result.innerText.includes('fan-shaped body')), { timeout: 60000 });
		page.removeListener('request', count);
		// A slow test machine may pause long enough for one or two more.
		expect(requests.length).toBeGreaterThan(0);
		expect(requests.length).toBeLessThan(6);
		// A page of rows is drawn; scrolling to the end draws more, and the first stays put.
		const first = await page.evaluate(() => document.getElementsByClassName('searchResult')[0].innerText);
		expect(await page.evaluate(() => document.getElementsByClassName('searchResult').length)).toBe(100);
		await page.evaluate(() => {
			const list = document.getElementById('paperResults');
			list.scrollTop = list.scrollHeight;
		});
		await page.waitForFunction(() => document.getElementsByClassName('searchResult').length > 100, { timeout: 30000 });
		expect(await page.evaluate(() => document.getElementsByClassName('searchResult')[0].innerText)).toBe(first);
	}, 90000);
});
