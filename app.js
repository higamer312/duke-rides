const $ = selector => document.querySelector(selector);
const apiBase = window.RIDEPOOL_API || (['localhost','127.0.0.1'].includes(location.hostname) ? 'http://localhost:8765' : '');
const plan = $('#plan').elements;
const providers = ['uber','lyft','one'];
const money = cents => new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(cents / 100);
const clock = hour => (hour % 12 || 12) + (hour < 12 ? ' AM' : ' PM');
const today = new Intl.DateTimeFormat('sv-SE',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const auth = $('#auth');
let token = sessionStorage.getItem('ridepool-session') || '';
let netid = '';
let draft = new Map();
let route = '';

function element(tag, text) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
}
async function request(path, data = {}) {
  if (!apiBase) throw new Error('The verification service has not been connected yet.');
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
function setSession(value) {
  token = value;
  sessionStorage.setItem('ridepool-session',value);
  $('#account').textContent = token ? 'Sign out' : 'Sign in';
}
function showAuth() {
  $('#authmsg').textContent = apiBase ? '' : 'Email verification is offline until the service is connected.';
  auth.showModal();
}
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
function fareTable() {
  const key = JSON.stringify([plan.pickup.value,plan.destination.value,plan.day.value]);
  if (key !== route) { draft.clear(); route = key; }
  const body = $('#quotes');
  body.replaceChildren();
  for (let hour = +plan.start.value; hour <= +plan.end.value; hour++) {
    const row = body.insertRow();
    row.dataset.hour = plan.day.value + 'T' + String(hour).padStart(2,'0') + ':00';
    const title = element('th',clock(hour));
    title.scope = 'row';
    row.append(title);
    const values = draft.get(hour) || {};
    for (const provider of providers) {
      const input = element('input');
      Object.assign(input,{type:'number', min:'0.01', max:'9999', step:'0.01', placeholder:'—',value:values[provider] ?? ''});
      input.setAttribute('aria-label',provider + ' fare at ' + clock(hour));
      input.oninput = () => {
        values[provider] = input.value;
        draft.set(hour,values);
        updateSplit();
      };
      row.insertCell().append(input);
    }
    const split = row.insertCell();
    function updateSplit() {
      const fares = Object.values(values).map(Number).filter(n => n > 0);
      split.textContent = fares.length ? money(100 * Math.min(...fares) / (1 + +plan.seats.value)) : '—';
    }
    updateSplit();
  }
}
for (let h = 0; h < 24; h++) {
  for (const select of [plan.start,plan.end]) select.add(new Option(clock(h),h));
}
plan.day.min = today;
plan.day.value = today;
plan.start.value = '12';
plan.end.value = '14';
for (const field of [plan.start,plan.end,plan.day,plan.seats,plan.pickup,plan.destination]) {
  field.onchange = () => {
    if (+plan.end.value < +plan.start.value) {
      if (field === plan.end) plan.start.value = plan.end.value;
      else plan.end.value = plan.start.value;
    }
    fareTable();
  };
}
function tableForRide(ride) {
  const table = element('table');
  const header = table.createTHead().insertRow();
  for (const name of ['Hour (ET)','Uber','Lyft','Uber One','Each if full']) header.append(element('th',name));
  for (const [hour,quotes] of Object.entries(ride.slots).sort()) {
    const row = table.insertRow();
    row.insertCell().textContent = clock(+hour.slice(11,13));
    const fares = providers.map(k => quotes[k]).filter(Number.isFinite);
    for (const k of providers) row.insertCell().textContent = quotes[k] ? money(quotes[k]) : '—';
    row.insertCell().textContent = fares.length ? money(Math.min(...fares)/(ride.seats+1)) : '—';
  }
  return table;
}
function rideCard(ride) {
  const card = element('article');
  card.className = 'ride';
  const hours = Object.keys(ride.slots).sort();
  card.append(element('h3',ride.pickup + ' → ' + ride.destination),
    element('p',hours[0].slice(0,10) + ' · ' + ride.available + ' open seats · ' + ride.bags + ' bags in group'),
    tableForRide(ride));
  const form = element('form');
  form.className = 'actions';
  const select = element('select');
  const bags = element('input');
  Object.assign(bags,{type:'number',value:'1',min:'0',max:'10',required:true});
  const joining = !ride.host && !ride.joined;
  if (joining && !ride.available) { card.append(element('p','Ride full')); return card; }
  const share = element('input');
  share.type = 'checkbox';
  if (joining) {
    for (const hour of hours) select.add(new Option(clock(+hour.slice(11,13)),hour));
    for (const [name,input] of [['Depart at',select],['Your bags',bags]]) {
      const label = element('label',name);
      label.append(input);
      form.append(label);
    }
  }
  if (joining) {
    const choice = element('label','Share my phone with this group in the two hours before departure.');
    choice.className = 'opt';
    choice.prepend(share);
    form.append(choice);
  }
  for (const contact of ride.contacts) {
    const link = element('a',contact.role + ' · ' + contact.phone);
    link.href = 'tel:' + contact.phone;
    card.append(link,element('br'));
  }
  form.append(element('button',ride.host ? 'Cancel ride' : ride.joined ? 'Leave ride' : 'Join ride'));
  const status = element('output');
  status.setAttribute('role','status');
  task(form,status,async () => {
    if (ride.host && !confirm('Cancel this ride for the whole group?')) return;
    await request(ride.host ? '/cancel' : ride.joined ? '/leave' : '/join',{ride:ride.id,hour:select.value,bags:+bags.value,share:share.checked});
    await refresh();
  });
  card.append(form,status);
  return card;
}
async function refresh() {
  const board = $('#rides');
  if (!token) {
    board.replaceChildren(element('p','Sign in with your Duke email to see student schedules.'));
    const button = element('button','View rides');
    button.onclick = showAuth;
    board.append(button);
    return;
  }
  try {
    const rows = await request('/board');
    board.replaceChildren(...rows.map(rideCard));
    if (!rows.length) board.textContent = 'No upcoming rides. Post the hours you can leave.';
  } catch (error) { board.textContent = error.message; }
}
task($('#plan'),$('#notice'),async () => {
  if (!token) { showAuth(); return; }
  const slots = Array.from($('#quotes').rows,row => {
    const values = draft.get(+row.dataset.hour.slice(11,13)) || {};
    return {hour:row.dataset.hour,...Object.fromEntries(providers.map(k => [k,values[k] ? Math.round(+values[k]*100) : null]))};
  });
  await request('/post',{pickup:plan.pickup.value,destination:plan.destination.value,seats:+plan.seats.value,bags:+plan.bags.value,share:plan.share.checked,slots});
  $('#notice').textContent = 'Your schedule is on the board.';
  await refresh();
});
task($('#identity'),$('#authmsg'),async () => {
  netid = $('#identity').elements.netid.value.trim().toLowerCase();
  await request('/send',{netid});
  $('#sent').textContent = 'Enter the code sent to ' + netid + '@duke.edu.';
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
task($('#verify'),$('#authmsg'),async () => {
  const fields = $('#verify').elements;
  const result = await request('/verify',{netid,code:fields.code.value,phone:fields.phone.value});
  setSession(result.token);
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
setSession(token);
fareTable();
refresh();
