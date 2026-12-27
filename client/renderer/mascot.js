// Совёнок Совон — талисман Созвона. Совы не спят по ночам, как и геймеры; в больших наушниках он слышит
// всех и собирает друзей в созвон. Живёт там, где пока пусто: в новом чате, без друзей, в канале без комнат.

function sovonLids(x, y) {
  return `<g transform="translate(${x} ${y}) rotate(7)" clip-path="url(#sovon-eye)">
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
