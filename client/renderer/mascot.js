// Совёнок Совон — талисман Созвона. Совы не спят по ночам, как и геймеры; в больших наушниках он слышит
// всех и собирает друзей в созвон. Живёт там, где пока пусто: в новом чате, без друзей, в канале без комнат.

function sovonLids(x, y) {
  return `<g transform="translate(${x} ${y}) rotate(7)" clip-path="url(#sovon-eye)">
    <g class="sovon-iris">
      <circle r="115" fill="url(#sovon-rim)"/>
      <circle r="102" fill="url(#sovon-honey)"/>
      <circle r="90" fill="none" stroke="#ffe8a1" opacity=".27" stroke-width="15" stroke-dasharray="2 7"/>
      <circle r="80" fill="url(#sovon-pupil)"/>
      <ellipse cx="-18" cy="-48" rx="68" ry="33" fill="url(#sovon-sky)" transform="rotate(-18)"/>
      <ellipse cx="-30" cy="-43" rx="23" ry="20" fill="#fffaf0"/>
      <circle cx="26" cy="-27" r="10" fill="#fff9f4" opacity=".94"/>
      <path d="M37 78Q62 67 72 43" fill="none" stroke="#fff1b1" stroke-width="8" opacity=".73" stroke-linecap="round"/>
    </g>
    <path class="sovon-lower" fill="#eedbe7" d="M-131 -13Q0 58 131 -13V160H-131Z"/>
    <g class="sovon-upper">
      <path fill="url(#sovon-lid)" d="M-131 -160H131V-13Q0 58 -131 -13Z"/>
      <path stroke="#30193b" stroke-width="17" d="M-131 -13Q0 58 131 -13"/>
    </g>
  </g>`;
}

const SOVON_SVG = `
  <span class="owl-stage" aria-hidden="true">
    <span class="sovon">
      <svg class="sovon-layer" viewBox="0 0 1254 1254">
        <path fill="url(#sovon-shoulder)" d="M211 619C195 741 168 905 237 1006Q334 990 379 861V655Z"/>
      </svg>
      <img class="studio-owl" src="studio/owl.png" alt="" draggable="false">
      <svg class="sovon-layer" viewBox="0 0 1254 1254">
        ${sovonLids(449, 545)}
        ${sovonLids(803, 591)}
      </svg>
      <span class="sovon-wing"></span>
    </span>
  </span>`;
document.body.insertAdjacentHTML('beforeend', `  <svg class="sovon-defs" aria-hidden="true" focusable="false">
    <defs>
      <clipPath id="sovon-body" clipPathUnits="objectBoundingBox">
        <path transform="scale(.000797448)" d="M0 0H1254V1254H0V965H217Q306 946 331 809Q309 719 197 660Q147 634 99 652H0Z"/>
      </clipPath>
      <clipPath id="sovon-wing" clipPathUnits="objectBoundingBox">
        <path transform="scale(.000797448)" d="M53 678Q106 619 200 662Q315 721 340 810C337 866 281 962 229 957Q115 952 103 884L50 882Z"/>
      </clipPath>
      <clipPath id="sovon-eye"><ellipse rx="120" ry="122"/></clipPath>
      <radialGradient id="sovon-shoulder" cx=".59" cy=".45" r=".7">
        <stop stop-color="#341562"/><stop offset=".76" stop-color="#633a9b"/><stop offset="1" stop-color="#ffc7b8"/>
      </radialGradient>
      <linearGradient id="sovon-rim" x2="0" y2="1">
        <stop stop-color="#321c35"/><stop offset="1" stop-color="#693b38"/>
      </linearGradient>
      <linearGradient id="sovon-honey" x2=".14" y2="1">
        <stop stop-color="#713931"/><stop offset=".44" stop-color="#cc702a"/>
        <stop offset=".8" stop-color="#ffbf50"/><stop offset="1" stop-color="#ffe595"/>
      </linearGradient>
      <radialGradient id="sovon-pupil" cx=".59" cy=".2" r=".82">
        <stop stop-color="#37213d"/><stop offset=".6" stop-color="#21132a"/><stop offset="1" stop-color="#4b2741"/>
      </radialGradient>
      <linearGradient id="sovon-sky" x2="0" y2="1">
        <stop stop-color="#fff5ff" stop-opacity=".45"/><stop offset="1" stop-color="#fff5ff" stop-opacity="0"/>
      </linearGradient>
      <linearGradient id="sovon-lid" x2="0" y2="1">
        <stop stop-color="#eddaeb"/><stop offset=".75" stop-color="#f8e9eb"/><stop offset="1" stop-color="#d8b8d3"/>
      </linearGradient>
    </defs>
  </svg>`);
document.getElementById('auth-mascot').innerHTML = SOVON_SVG;

/** Пустое место с Совоном: картинка, заголовок и подсказка (small — для узких мест) */
function mascot(title, text, { small = false, actions = [] } = {}) {
  const box = document.createElement('div');
  box.className = `mascot${small ? ' small' : ''}`;
  box.innerHTML = SOVON_SVG;
  const h = document.createElement('b');
  h.className = 'mascot-title';
  h.textContent = title;
  box.append(h);
  if (text) {
    const p = document.createElement('p');
    p.className = 'muted';
    p.textContent = text;
    box.append(p);
  }
  if (actions.length) {
    const row = document.createElement('div');
    row.className = 'mascot-actions';
    for (const action of actions) {
      const button = Object.assign(document.createElement('button'), {
        type: 'button',
        className: action.primary ? 'btn primary' : 'btn',
        textContent: action.label,
      });
      button.onclick = action.run;
      row.append(button);
    }
    box.append(row);
  }
  return box;
}
