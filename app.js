const repo = 'higamer312/duke-rides';
const github = 'https://github.com/' + repo;
const form = document.querySelector('form');
const fields = form.elements;
const board = document.querySelector('#rides');
const search = document.querySelector('#search');
const money = new Intl.NumberFormat('en-US', {style:'currency', currency:'USD'});
const stamp = new Intl.DateTimeFormat('sv-SE', {
  timeZone:'America/New_York', year:'numeric', month:'2-digit', day:'2-digit',
  hour:'2-digit', minute:'2-digit', hourCycle:'h23'
});
const now = () => stamp.format(new Date());
let rides = [];
let status = 'Loading rides…';

function estimate() {
  const total = fields.fare.valueAsNumber;
  document.querySelector('#share').value = total > 0 ? money.format(total / (1 + Number(fields.seats.value))) : '—';
}
fields.day.min = now().slice(0, 10);
form.addEventListener('input', () => {
  fields.time.setCustomValidity('');
  estimate();
});
form.addEventListener('submit', event => {
  event.preventDefault();
  const ride = Object.fromEntries(new FormData(form));
  ride.from = ride.from.trim();
  ride.to = ride.to.trim();
  if (!ride.from || !ride.to) {
    const input = ride.from ? fields.to : fields.from;
    input.value = '';
    input.reportValidity();
    return;
  }
  if (ride.day + ' ' + ride.time <= now()) {
    fields.time.setCustomValidity('Choose an upcoming departure in Durham time.');
    fields.time.reportValidity();
    return;
  }
  const url = new URL(github + '/issues/new');
  url.searchParams.set('title', ride.from + ' → ' + ride.to);
  url.searchParams.set('body', [
    'Departure: ' + ride.day + ' at ' + ride.time + ' (Durham time)',
    'Open seats: ' + ride.seats + ' · Host bags: ' + ride.bags,
    'Estimated total: ' + money.format(ride.fare),
    'Comment to request a seat and include how many bags you have.',
    '', 'Ridepool data (used by the ride board)', '```json', JSON.stringify(ride), '```'
  ].join('\n'));
  location.assign(url);
});

function parseRide(issue) {
  if (issue.pull_request) return null;
  const block = (issue.body || '').match(/Ridepool data \(used by the ride board\)\s+```json\s+([^\n]+)\s+```/);
  if (!block) return null;
  try {
    const r = JSON.parse(block[1]);
    if (!['from','to'].every(k => typeof r[k] === 'string' && r[k].trim() && r[k].length <= 70)
      || !/^\d{4}-\d{2}-\d{2}$/.test(r.day) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(r.time)
      || !/^[1-5]$/.test(r.seats) || !/^(\d|10)$/.test(r.bags)
      || !(Number(r.fare) > 0 && Number(r.fare) <= 9999)) return null;
    return {...r, number:issue.number, host:issue.user.login};
  } catch { return null; }
}
function render() {
  board.replaceChildren();
  if (status) { board.textContent = status; return; }
  const query = search.value.toLowerCase().trim();
  const upcoming = rides.filter(r => r.day + ' ' + r.time > now());
  const matches = upcoming.filter(r => (r.from + ' ' + r.to).toLowerCase().includes(query));
  if (!matches.length) board.textContent = upcoming.length ? 'No rides match that route.' : 'No upcoming rides yet. Post your departure below.';
  for (const r of matches) {
    const card = document.createElement('article');
    card.className = 'ride';
    const title = document.createElement('h3');
    title.textContent = r.from + ' → ' + r.to;
    const schedule = document.createElement('p');
    schedule.textContent = r.day + ' at ' + r.time + ' ET · @' + r.host;
    const details = document.createElement('p');
    details.textContent = r.seats + ' open seat(s) listed · ' + r.bags + ' host bag(s) · ' + money.format(r.fare) + ' total · ' + money.format(r.fare / (1 + Number(r.seats))) + ' each if full';
    const join = document.createElement('a');
    join.href = github + '/issues/' + r.number;
    join.textContent = 'View ride & request a seat ↗';
    card.append(title, schedule, details, join);
    board.append(card);
  }
}
async function refresh() {
  const button = document.querySelector('#refresh');
  button.disabled = true;
  status = 'Loading rides…';
  render();
  try {
    const result = [];
    for (let page = 1; ; page++) {
      const response = await fetch('https://api.github.com/repos/' + repo + '/issues?state=open&per_page=100&page=' + page);
      if (!response.ok) throw new Error();
      const issues = await response.json();
      result.push(...issues.map(parseRide).filter(Boolean));
      if (issues.length < 100) break;
    }
    rides = result.sort((a,b) => (a.day+a.time).localeCompare(b.day+b.time));
    status = '';
  } catch {
    status = 'The live board is unavailable. Use Refresh to try again.';
  } finally {
    render();
    button.disabled = false;
  }
}
search.addEventListener('input', render);
document.querySelector('#refresh').addEventListener('click', refresh);
estimate();
refresh();
