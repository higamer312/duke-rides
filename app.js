const $ = selector => document.querySelector(selector);
const local = ['localhost','127.0.0.1'].includes(location.hostname);
const apiBase = window.RIDEPOOL_API || (local ? 'http://localhost:8765' : '');
const demo = new URLSearchParams(location.search).has('demo') || !apiBase;
const plan = $('#plan').elements;
const providers = ['uber','lyft','one'];
const names = {uber:'Uber',lyft:'Lyft',one:'Uber One'};
const money = cents => new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(cents / 100);
const clock = hour => (hour % 12 || 12) + (hour < 12 ? ' AM' : ' PM');
const etFormat = new Intl.DateTimeFormat('sv-SE',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const nowET = () => etFormat.format(new Date()).replace(' ','T');
const today = nowET().slice(0,10);
const auth = $('#auth');
let token = sessionStorage.getItem('ridepool-session') || '';
let netid = '', phone = '';
let draft = new Map();
let route = '';

// ---------- Fare estimates ----------
// Neither Uber nor Lyft offers a public price API (Uber's terms forbid using its API
// for price comparison), so these are rough, editable estimates for Duke → RDU.
const RDU = {lat:35.8801, lng:-78.7880};
const TRIP = {miles:17, minutes:25};
const RATES = {
  uber:{base:1.25, mile:1.10, minute:0.28, fee:2.95, minimum:9},
  lyft:{base:1.15, mile:1.12, minute:0.27, fee:2.85, minimum:9},
};
function demand(hour) {
  if (hour >= 4 && hour <= 6) return 1.25;   // early-flight rush
  if (hour >= 16 && hour <= 18) return 1.2;  // evening traffic
  if (hour >= 7 && hour <= 9) return 1.1;
  if (hour >= 22 || hour <= 1) return 1.1;
  return 1;
}
function toRDU(destination) { return /\b(rdu|raleigh.durham|airport)\b/i.test(destination); }
function estimate(provider, hour, destination = plan.destination.value) {
  if (!toRDU(destination)) return null;
  if (provider === 'one') {
    const uber = estimate('uber', hour, destination);
    return Math.round(uber * (1 - cashback() / 100));
  }
  const r = RATES[provider];
  const fare = (r.base + r.mile * TRIP.miles + r.minute * TRIP.minutes) * demand(hour) + r.fee;
  return Math.round(100 * Math.max(fare, r.minimum));
}
function cashback() { return Math.min(20, Math.max(0, +plan.cashback.value || 0)); }
function setLinks() {
  const name = encodeURIComponent(plan.destination.value);
  const rdu = toRDU(plan.destination.value);
  $('#uberlink').href = rdu
    ? `https://m.uber.com/ul/?action=setPickup&pickup=my_location&dropoff[latitude]=${RDU.lat}&dropoff[longitude]=${RDU.lng}&dropoff[nickname]=${name}`
    : 'https://m.uber.com/';
  $('#lyftlink').href = rdu
    ? `https://lyft.com/ride?id=lyft&destination[latitude]=${RDU.lat}&destination[longitude]=${RDU.lng}`
    : 'https://ride.lyft.com/';
  for (const [id, app] of [['#uberlink','Uber'],['#lyftlink','Lyft']]) $(id).textContent = rdu ? `Open ${app} with RDU set ↗` : `Check ${app} ↗`;
}
// Real quote if entered, otherwise estimate. Returns [cents, isEstimate].
function fareFor(quotes, provider, hour, destination) {
  if (Number.isFinite(quotes[provider]) && quotes[provider] > 0) return [quotes[provider], false];
  if (provider === 'one' && quotes.uber > 0) return [Math.round(quotes.uber * (1 - cashback() / 100)), true];
  const e = estimate(provider, hour, destination);
  return e ? [e, true] : [null, true];
}
function cheapest(quotes, hour, destination) {
  let best = null;
  for (const p of providers) {
    const [cents, est] = fareFor(quotes, p, hour, destination);
    if (cents && (!best || cents < best.cents)) best = {provider:p, cents, est};
  }
  return best;
}
function fareText(cents, est) { return cents ? (est ? '~' : '') + money(cents) : '—'; }

// ---------- Demo backend (localStorage) ----------
const store = {
  load() {
    let data = JSON.parse(localStorage.getItem('ridepool-demo') || 'null');
    if (!data) {
      const tomorrow = new Date(Date.parse(today + 'T12:00Z') + 86400000).toISOString().slice(0,10);
      const slot = h => tomorrow + 'T' + String(h).padStart(2,'0') + ':00';
      data = {next:3, users:{demohost1:'+19195550101', demohost2:'+19195550102'}, codes:{}, sessions:{}, rides:[
        {id:1, host:'demohost1', pickup:'Bryan Center', destination:'RDU Airport', seats:3, bags:2, share:true, chosen:null, riders:[],
         slots:{[slot(5)]:{uber:3900,lyft:3650,one:null}, [slot(6)]:{uber:null,lyft:null,one:null}}},
        {id:2, host:'demohost2', pickup:'East Campus bus stop', destination:'RDU Airport', seats:2, bags:1, share:true, chosen:null, riders:[],
         slots:{[slot(14)]:{uber:3200,lyft:null,one:3040}, [slot(15)]:{uber:null,lyft:null,one:null}, [slot(16)]:{uber:null,lyft:null,one:null}}},
      ]};
    }
    return data;
  },
  save(data) { localStorage.setItem('ridepool-demo', JSON.stringify(data)); },
};
function fail(message) { throw new Error(message); }
function demoApi(path, data) {
  const db = store.load();
  const now = nowET();
  const result = (() => {
    if (path === '/send') {
      const code = String(Math.floor(Math.random() * 1e6)).padStart(6,'0');
      db.codes[data.netid] = code;
      return {demoCode:code};
    }
    if (path === '/verify') {
      if (db.codes[data.netid] !== data.code) fail('That code did not match.');
      if (!db.users[data.netid]) {
        let p = String(data.phone || '').replace(/[\s().-]/g,'');
        if (/^\d{10}$/.test(p)) p = '+1' + p;
        if (!/^\+[1-9]\d{7,14}$/.test(p)) fail('Enter a valid phone number.');
        db.users[data.netid] = p;
      }
      delete db.codes[data.netid];
      const fresh = 'demo-' + data.netid + '-' + Math.random().toString(36).slice(2);
      db.sessions[fresh] = data.netid;
      return {token:fresh};
    }
    const me = db.sessions[token];
    if (!me) { setSession(''); fail('Verify your Duke email to continue.'); }
    if (path === '/logout') { delete db.sessions[token]; return {}; }
    if (path === '/post') {
      const slots = {};
      for (const s of data.slots) {
        if (s.hour <= now) continue;
        slots[s.hour] = {uber:s.uber, lyft:s.lyft, one:s.one};
      }
      if (!Object.keys(slots).length) fail('Choose a future departure hour.');
      db.rides.push({id:db.next++, host:me, pickup:data.pickup.trim(), destination:data.destination.trim(), seats:data.seats, bags:data.bags, share:data.share, chosen:null, riders:[], slots});
      return {};
    }
    if (path === '/board') {
      return db.rides.flatMap(r => {
        const slots = Object.fromEntries(Object.entries(r.slots).filter(([h]) => h > now && (!r.chosen || h === r.chosen)));
        if (!Object.keys(slots).length) return [];
        const joined = r.riders.some(x => x.netid === me);
        const contacts = [];
        if ((joined || r.host === me) && r.riders.length && r.chosen) {
          const minutes = (Date.parse(r.chosen + 'Z') - Date.parse(now + 'Z')) / 60000;
          if (minutes > 0 && minutes <= 120) {
            const sharing = r.riders.filter(x => x.share).map(x => x.netid);
            if (r.share) sharing.push(r.host);
            for (const n of sharing) if (n !== me) contacts.push({role:n === r.host ? 'Host' : 'Rider', phone:db.users[n]});
          }
        }
        return [{id:r.id, pickup:r.pickup, destination:r.destination, seats:r.seats, bags:r.bags + r.riders.reduce((a,x) => a + x.bags, 0),
          slots, available:r.seats - r.riders.length, host:r.host === me, joined, contacts}];
      }).sort((a,b) => Object.keys(a.slots).sort()[0].localeCompare(Object.keys(b.slots).sort()[0]));
    }
    const r = db.rides.find(x => x.id === data.ride) || fail('This ride is no longer available.');
    if (path === '/cancel') {
      if (r.host !== me) fail('Only the host can cancel.');
      db.rides = db.rides.filter(x => x !== r);
    } else if (path === '/leave') {
      r.riders = r.riders.filter(x => x.netid !== me);
      if (!r.riders.length) r.chosen = null;
    } else if (path === '/join') {
      if (!(data.hour in r.slots) || data.hour <= now || (r.chosen && r.chosen !== data.hour)) fail('This hour is unavailable.');
      if (r.host === me) fail('You already host this ride.');
      if (r.riders.length >= r.seats || r.riders.some(x => x.netid === me)) fail('Seat unavailable or already joined.');
      r.riders.push({netid:me, bags:data.bags, share:data.share});
      r.chosen = data.hour;
    } else fail('Unknown action.');
    return {};
  })();
  store.save(db);
  return result;
}

// ---------- Shared helpers ----------
function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}
async function request(path, data = {}) {
  if (demo) return demoApi(path, data);
  const response = await fetch(apiBase + path, {
    method:'POST', headers:{'Content-Type':'application/json',Authorization:'Bearer ' + token},
    body:JSON.stringify(data)
  });
  const result = await response.json();
  if (!response.ok) {
    if (response.status === 401 && path !== '/verify') setSession('');
    throw new Error(result.error || 'Please try again.');
  }
  return result;
}
function setSession(value, who = '') {
  token = value;
  sessionStorage.setItem('ridepool-session', value);
  if (who) sessionStorage.setItem('ridepool-netid', who);
  if (!value) sessionStorage.removeItem('ridepool-netid');
  $('#account').textContent = token ? 'Sign out' : 'Sign in';
  $('#who').textContent = token ? (sessionStorage.getItem('ridepool-netid') || '') + '@duke.edu' : '';
}
function showAuth() { auth.showModal(); }
function task(form, status, action) {
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const button = event.submitter;
    if (button) button.disabled = true;
    status.textContent = '';
    try { await action(); } catch (error) { status.textContent = error.message; }
    finally { if (button) button.disabled = false; }
  });
}

// ---------- Planner ----------
function fareTable() {
  const key = JSON.stringify([plan.pickup.value, plan.destination.value, plan.day.value]);
  if (key !== route) { draft.clear(); route = key; }
  setLinks();
  const body = $('#quotes');
  body.replaceChildren();
  for (let hour = +plan.start.value; hour <= +plan.end.value; hour++) {
    const row = body.insertRow();
    row.dataset.hour = plan.day.value + 'T' + String(hour).padStart(2,'0') + ':00';
    const title = element('th', clock(hour));
    title.scope = 'row';
    row.append(title);
    const values = draft.get(hour) || {};
    const inputs = {};
    for (const provider of providers) {
      const input = element('input');
      Object.assign(input, {type:'number', min:'1', max:'9999', step:'0.01', value:values[provider] ?? ''});
      input.setAttribute('aria-label', names[provider] + ' fare at ' + clock(hour));
      input.oninput = () => { values[provider] = input.value; draft.set(hour, values); update(); };
      inputs[provider] = input;
      row.insertCell().append(input);
    }
    const best = row.insertCell(), split = row.insertCell();
    split.className = 'each';
    function update() {
      const quotes = Object.fromEntries(providers.map(p => [p, values[p] ? Math.round(+values[p] * 100) : null]));
      for (const p of providers) {
        const [cents] = fareFor({...quotes, [p]:null}, p, hour);
        inputs[p].placeholder = cents ? '~' + (cents / 100).toFixed(0) : '—';
      }
      const b = cheapest(quotes, hour);
      best.textContent = b ? names[b.provider] : '—';
      split.textContent = b ? fareText(Math.round(b.cents / (1 + +plan.seats.value)), b.est) : '—';
    }
    update();
  }
}
for (let h = 0; h < 24; h++) for (const select of [plan.start, plan.end]) select.add(new Option(clock(h), h));
plan.day.min = today;
plan.day.value = today;
const nextHour = Math.min(23, +nowET().slice(11,13) + 1);
plan.start.value = String(nextHour);
plan.end.value = String(Math.min(23, nextHour + 2));
for (const field of [plan.start, plan.end, plan.day, plan.seats, plan.pickup, plan.destination, plan.cashback]) {
  field.addEventListener('change', () => {
    if (+plan.end.value < +plan.start.value) {
      if (field === plan.end) plan.start.value = plan.end.value;
      else plan.end.value = plan.start.value;
    }
    fareTable();
  });
}
$('#changedest').onclick = () => {
  plan.destination.hidden = false;
  $('#destlabel').hidden = true;
  $('#changedest').hidden = true;
  plan.destination.focus();
};

// ---------- Board ----------
function tableForRide(ride) {
  const table = element('table');
  const header = table.createTHead().insertRow();
  for (const name of ['Hour','Uber','Lyft','Uber One','Each if full']) header.append(element('th', name));
  for (const [slot, quotes] of Object.entries(ride.slots).sort()) {
    const hour = +slot.slice(11,13);
    const row = table.insertRow();
    row.insertCell().textContent = clock(hour);
    for (const p of providers) {
      const [cents, est] = fareFor(quotes, p, hour, ride.destination);
      const cell = row.insertCell();
      cell.textContent = fareText(cents, est);
      if (est) cell.className = 'est';
    }
    const b = cheapest(quotes, hour, ride.destination);
    const cell = row.insertCell();
    cell.textContent = b ? fareText(Math.round(b.cents / (ride.seats + 1)), b.est) : '—';
    cell.className = 'each' + (b && b.est ? ' est' : '');
  }
  return table;
}
function rideCard(ride) {
  const card = element('article', undefined, 'ride');
  const hours = Object.keys(ride.slots).sort();
  const day = new Date(hours[0].slice(0,10) + 'T12:00Z').toLocaleDateString('en-US',{weekday:'short',month:'short',day:'numeric',timeZone:'UTC'});
  const badge = ride.host ? ' · your ride' : ride.joined ? ' · joined' : '';
  card.append(element('h3', ride.pickup + ' → ' + ride.destination),
    element('p', day + ' · ' + ride.available + ' of ' + ride.seats + ' seats open · ' + ride.bags + ' bags' + badge, 'meta'),
    tableForRide(ride));
  const joining = !ride.host && !ride.joined;
  if (joining && !ride.available) { card.append(element('p','Ride full')); return card; }
  if (ride.contacts.length) {
    const box = element('div', undefined, 'contacts');
    box.append(element('b','Group contacts (departing soon)'));
    for (const contact of ride.contacts) {
      const link = element('a', contact.role + ' · ' + contact.phone);
      link.href = 'tel:' + contact.phone;
      box.append(link);
    }
    card.append(box);
  } else if (!joining) {
    card.append(element('p','Phone numbers of riders who opted in appear here two hours before departure.','hint'));
  }
  const form = element('form', undefined, 'actions');
  const select = element('select'), bags = element('input'), share = element('input');
  Object.assign(bags, {type:'number', value:'1', min:'0', max:'10', required:true});
  share.type = 'checkbox';
  share.checked = true;
  if (joining) {
    for (const hour of hours) select.add(new Option(clock(+hour.slice(11,13)), hour));
    for (const [name, input] of [['Leave at', select], ['Bags', bags]]) {
      const label = element('label', name);
      label.append(input);
      form.append(label);
    }
    const choice = element('label', 'Share my phone with the group 2 hrs before', 'opt');
    choice.prepend(share);
    form.append(choice);
  }
  const button = element('button', ride.host ? 'Cancel ride' : ride.joined ? 'Leave ride' : 'Join ride');
  if (joining) button.className = 'primary';
  form.append(button);
  const status = element('output');
  status.setAttribute('role','status');
  task(form, status, async () => {
    if (!token) { showAuth(); return; }
    if (ride.host && !confirm('Cancel this ride for the whole group?')) return;
    await request(ride.host ? '/cancel' : ride.joined ? '/leave' : '/join', {ride:ride.id, hour:select.value, bags:+bags.value, share:share.checked});
    await refresh();
  });
  card.append(form, status);
  return card;
}
async function refresh() {
  const board = $('#rides');
  if (!token) {
    board.replaceChildren(element('p','Sign in with your Duke NetID to see and join rides.'));
    const button = element('button','Sign in to view rides','primary');
    button.onclick = showAuth;
    board.append(button);
    return;
  }
  try {
    const rows = await request('/board');
    board.replaceChildren(...rows.map(rideCard));
    if (!rows.length) board.textContent = 'No upcoming rides yet. Post the hours you can leave below.';
  } catch (error) { board.textContent = error.message; }
}

// ---------- Forms ----------
task($('#plan'), $('#notice'), async () => {
  if (!token) { showAuth(); return; }
  const slots = Array.from($('#quotes').rows, row => {
    const values = draft.get(+row.dataset.hour.slice(11,13)) || {};
    return {hour:row.dataset.hour, ...Object.fromEntries(providers.map(k => [k, values[k] ? Math.round(+values[k] * 100) : null]))};
  });
  await request('/post', {pickup:plan.pickup.value, destination:plan.destination.value, seats:+plan.seats.value, bags:+plan.bags.value, share:plan.share.checked, slots});
  $('#notice').textContent = 'Posted. Your ride is on the board.';
  await refresh();
  $('#board').scrollIntoView({behavior:'smooth'});
});
task($('#identity'), $('#authmsg'), async () => {
  const fields = $('#identity').elements;
  netid = fields.netid.value.trim().toLowerCase().replace(/@duke\.edu$/,'');
  phone = fields.phone.value.trim();
  if (phone.replace(/\D/g,'').length < 10) throw new Error('Enter a phone number with area code.');
  const result = await request('/send', {netid});
  $('#sent').textContent = 'We sent a 6-digit code to ' + netid + '@duke.edu.';
  $('#democode').hidden = !result.demoCode;
  $('#democode').textContent = result.demoCode ? 'Demo mode: your code is ' + result.demoCode : '';
  $('#identity').hidden = true;
  $('#verify').hidden = false;
  $('#verify').elements.code.focus();
});
function resetAuth() {
  $('#identity').hidden = false;
  $('#verify').hidden = true;
  $('#verify').reset();
  $('#authmsg').textContent = '';
}
task($('#verify'), $('#authmsg'), async () => {
  const result = await request('/verify', {netid, code:$('#verify').elements.code.value, phone});
  setSession(result.token, netid);
  resetAuth();
  auth.close();
  await refresh();
});
$('#account').onclick = async () => {
  if (!token) { showAuth(); return; }
  try { await request('/logout'); } catch (error) { $('#notice').textContent = error.message; }
  setSession('');
  refresh();
};
$('.close').onclick = () => auth.close();
$('#restart').onclick = resetAuth;
$('#refresh').onclick = refresh;
$('#demo').hidden = !demo;
setSession(token);
fareTable();
refresh();
