// Decorative project covers, separate from the actual movie preview.
export function ProjectArt({ orbit }: { orbit: boolean }) {
  return <svg className="project-art" viewBox="0 0 560 210" preserveAspectRatio="xMaxYMid slice" aria-hidden="true">
    {orbit ? <>
      <path fill="#b6c7fe" d="M165 210Q325 210 560 54V210Z" />
      <path fill="#90adff" d="M264 210Q430 181 560 104V210Z" />
      <path fill="#6d8af3" d="M356 210Q490 178 560 140V210Z" />
      <circle cx="512" cy="42" r="10" fill="#fff" />
      <g className="project-orbit" transform="rotate(-27 431 106)">
        <ellipse cx="431" cy="106" rx="121" ry="29" fill="none" stroke="#5a71ed" strokeWidth="10"/>
        <circle cx="431" cy="106" r="66" fill="#374cda" />
        <path d="M365 106a66 66 0 0 1 132 0c-22 21-99 22-132 0" fill="#6889ff" />
        <path d="M367 90a66 66 0 0 1 127-4q-72 22-127 4" fill="#a0bbff" />
        <path d="M379 65a66 66 0 0 1 103 0q-56 13-103 0" fill="#edf4ff"/>
        <path d="M310 106a121 29 0 0 0 242 0" fill="none" stroke="#fff" strokeWidth="10" />
        <ellipse cx="431" cy="106" rx="138" ry="36" fill="none" stroke="#ffffffac" strokeWidth="1.2" strokeDasharray="1 5" />
      </g>
      <path d="M342 34q0 13 12 13-12 0-12 13 0-13-12-13 12 0 12-13M519 112q0 8 8 8-8 0-8 8 0-8-8-8 8 0 8-8" fill="#4056d6" />
      <path d="M476 156q0 15 15 15-15 0-15 15 0-15-15-15 15 0 15-15" fill="white" />
    </> : <>
      <circle cx="455" cy="111" r="81" fill="#ffac72" />
      <circle cx="455" cy="111" r="97" stroke="#fff9" fill="none" />
      <path fill="#ffc099" d="M80 210q128-38 221-32c96 6 143-90 259-80v112Z" />
      <path fill="#ff9466" d="M206 210c110-50 144-31 213-55 58-20 88-47 141-39v94Z" />
      <path fill="#fa6946" d="M311 210c113-49 147-9 249-71v71Z" />
      <path fill="#da4737" d="M391 210q48-19 87-18t82-22v40Z" />
      <path d="M181 182c112-3 168-46 140-66-26-18-56 69 54 6" stroke="#b84a32" strokeDasharray="4 5" strokeLinecap="round" strokeWidth="1.6" fill="none" />
      <g className="project-plane">
        <path d="M343 78 509 40 401 139 386 99Z" fill="#fffdf7"/>
        <path d="M386 99 509 40 404 109 401 139Z" fill="#ff7650"/>
        <path d="M401 139 404 109 435 120Z" fill="#b9381a" />
        <path d="m404 109 105-69-47 103Z" fill="#fff8ed"/>
      </g>
    </>}
  </svg>;
}
