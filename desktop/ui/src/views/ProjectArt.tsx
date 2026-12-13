// Decorative project covers, separate from the actual movie preview.
export function ProjectArt({ orbit }: { orbit: boolean }) {
  return <svg className="project-art" viewBox="0 0 560 210" preserveAspectRatio="xMaxYMid slice" aria-hidden="true">
    {orbit ? <>
      <path fill="#cbcbcb" d="M165 210Q325 210 560 54V210Z" />
      <path fill="#b2b2b2" d="M264 210Q430 181 560 104V210Z" />
      <path fill="#929292" d="M356 210Q490 178 560 140V210Z" />
      <circle cx="512" cy="42" r="10" fill="#fff" />
      <g className="project-orbit" transform="rotate(-27 431 106)">
        <ellipse cx="431" cy="106" rx="121" ry="29" fill="none" stroke="#7e7e7e" strokeWidth="10"/>
        <circle cx="431" cy="106" r="66" fill="#5c5c5c" />
        <path d="M365 106a66 66 0 0 1 132 0c-22 21-99 22-132 0" fill="#929292" />
        <path d="M367 90a66 66 0 0 1 127-4q-72 22-127 4" fill="#bebebe" />
        <path d="M379 65a66 66 0 0 1 103 0q-56 13-103 0" fill="#f4f4f4"/>
        <path d="M310 106a121 29 0 0 0 242 0" fill="none" stroke="#fff" strokeWidth="10" />
        <ellipse cx="431" cy="106" rx="138" ry="36" fill="none" stroke="#ffffffac" strokeWidth="1.2" strokeDasharray="1 5" />
      </g>
      <path d="M342 34q0 13 12 13-12 0-12 13 0-13-12-13 12 0 12-13M519 112q0 8 8 8-8 0-8 8 0-8-8-8 8 0 8-8" fill="#646464" />
      <path d="M476 156q0 15 15 15-15 0-15 15 0-15-15-15 15 0 15-15" fill="white" />
    </> : <>
      <circle cx="455" cy="111" r="81" fill="#b8b8b8" />
      <circle cx="455" cy="111" r="97" stroke="#fff9" fill="none" />
      <path fill="#cacaca" d="M80 210q128-38 221-32c96 6 143-90 259-80v112Z" />
      <path fill="#a8a8a8" d="M206 210c110-50 144-31 213-55 58-20 88-47 141-39v94Z" />
      <path fill="#888888" d="M311 210c113-49 147-9 249-71v71Z" />
      <path fill="#696969" d="M391 210q48-19 87-18t82-22v40Z" />
      <path d="M181 182c112-3 168-46 140-66-26-18-56 69 54 6" stroke="#626262" strokeDasharray="4 5" strokeLinecap="round" strokeWidth="1.6" fill="none" />
      <g className="project-plane">
        <path d="M343 78 509 40 401 139 386 99Z" fill="#fdfdfd"/>
        <path d="M386 99 509 40 404 109 401 139Z" fill="#939393"/>
        <path d="M401 139 404 109 435 120Z" fill="#545454" />
        <path d="m404 109 105-69-47 103Z" fill="#f8f8f8"/>
      </g>
    </>}
  </svg>;
}
