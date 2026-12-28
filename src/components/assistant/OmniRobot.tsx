import { memo, useId, type CSSProperties } from "react";
import type { AssistantTheme } from "../../types/assistantTheme";
import type { AssistantCharacterId } from "../../config/assistantCharacters";
import type { GrooveStyle } from "../../types/mediaDance";

const robotThemeClassById: Record<string, string> = {
  blue: "omni-robot-theme-blue",
  yellow: "omni-robot-theme-yellow",
  violet: "omni-robot-theme-violet",
  red: "omni-robot-theme-red",
  green: "omni-robot-theme-green",
};

interface SvgIds {
  armor: string;
  armorLight: string;
  specular: string;
  visor: string;
  visorBg: string;
  holoBody: string;
  glow: string;
}

interface OmniRobotProps {
  theme: AssistantTheme;
  characterId?: AssistantCharacterId;
  className?: string;
  animated?: boolean;
  activity?: "idle" | "thinking" | "dancing";
  danceTempo?: number;
  danceBpm?: number;
  grooveStyle?: GrooveStyle;
}

function OmniClassicCharacter({ ids }: { ids: SvgIds }) {
  return (
    <>
      {/* Head Group */}
      <g className="omni-robot-head">
        {/* Antennas */}
        <g className="omni-robot-antenna-left">
          <path
            d="M43 56 34 19l9-7 8 48Z"
            fill="#111827"
            stroke="#020617"
            strokeWidth="5"
            strokeLinejoin="round"
          />
          <circle cx="38" cy="16" r="3.5" fill="var(--robot-glow)" />
        </g>
        <g className="omni-robot-antenna-right">
          <path
            d="m137 56 9-37-9-7-8 48Z"
            fill="#111827"
            stroke="#020617"
            strokeWidth="5"
            strokeLinejoin="round"
          />
          <circle cx="142" cy="16" r="3.5" fill="var(--robot-glow)" />
        </g>

        {/* Head Shell */}
        <rect
          x="35"
          y="45"
          width="110"
          height="82"
          rx="39"
          fill={`url(#${ids.armor})`}
          stroke="#020617"
          strokeWidth="6"
        />
        <path
          d="M50 49c12-5 68-5 80 0"
          stroke={`url(#${ids.specular})`}
          strokeWidth="3"
          strokeLinecap="round"
          fill="none"
        />
        <path
          d="M48 54c13-24 71-29 86 0l-10 7H58Z"
          fill="#334155"
          stroke="#0f172a"
          strokeWidth="4"
        />

        {/* Visor Frame */}
        <path
          d="M60 63h60c9 0 16 8 14 17l-5 25c-1 8-9 14-17 14H68c-8 0-16-6-17-14l-5-25c-2-9 5-17 14-17Z"
          fill={`url(#${ids.visorBg})`}
          stroke="var(--robot-accent)"
          strokeWidth="5"
        />

        {/* Visor Scanner Beam */}
        <g className="omni-robot-scanner-beam">
          <line
            x1="52"
            y1="88"
            x2="128"
            y2="88"
            stroke="var(--robot-glow)"
            strokeWidth="2.5"
            strokeLinecap="round"
           
            opacity="0"
          />
        </g>

        {/* Eyes */}
        <g className="omni-robot-eyes">
          <g className="omni-robot-eye-left">
            <path
              d="M58 82c12-11 25-10 32 1-8 18-23 20-34 8Z"
              fill={`url(#${ids.visor})`}
             
            />
            <circle className="omni-robot-pupil-left" cx="74" cy="86" r="2.5" fill="#ffffff" />
          </g>
          <g className="omni-robot-eye-right">
            <path
              d="M122 82c-12-11-25-10-32 1 8 18 23 20 34 8Z"
              fill={`url(#${ids.visor})`}
             
            />
            <circle className="omni-robot-pupil-right" cx="106" cy="86" r="2.5" fill="#ffffff" />
          </g>
        </g>

        {/* Forehead Light */}
        <path
          className="omni-robot-forehead"
          d="M76 51h28l-4 8H80Z"
          fill="var(--robot-glow)"
         
        />

        {/* Ear Ornaments */}
        <path d="m47 59 9 3-5 42-12-6Z" fill="var(--robot-accent)" />
        <path d="m133 59-9 3 5 42 12-6Z" fill="var(--robot-accent)" />
      </g>

      {/* Torso */}
      <g className="omni-robot-body">
        <path
          d="M61 119h58l20 30-11 55H52l-11-55Z"
          fill={`url(#${ids.armor})`}
          stroke="#020617"
          strokeWidth="6"
          strokeLinejoin="round"
        />
        <path
          d="m66 125 24 16 24-16 9 31-33 23-33-23Z"
          fill="#1e293b"
          stroke="#020617"
          strokeWidth="4"
        />
        <circle cx="90" cy="151" r="15" fill="#020617" stroke="var(--robot-accent)" strokeWidth="5" />
        <circle
          className="omni-robot-core-aura"
          cx="90"
          cy="151"
          r="11"
          fill="none"
          stroke="var(--robot-glow)"
          strokeWidth="1.5"
          strokeDasharray="4 2"
          opacity="0.8"
        />
        <circle
          className="omni-robot-core"
          cx="90"
          cy="151"
          r="7"
          fill="var(--robot-glow)"
         
        />
        <path d="M65 169h50l-7 29H72Z" fill="#0f172a" stroke="#334155" strokeWidth="3" />
        <g className="omni-robot-chest-lights">
          <line x1="77" y1="174" x2="103" y2="174" stroke="var(--robot-accent)" strokeWidth="4" strokeLinecap="round" />
          <line x1="75" y1="183" x2="105" y2="183" stroke="var(--robot-accent)" strokeWidth="4" strokeLinecap="round" />
          <line x1="73" y1="192" x2="107" y2="192" stroke="var(--robot-accent)" strokeWidth="4" strokeLinecap="round" />
        </g>
      </g>

      {/* Left Arm */}
      <g className="omni-arm-left">
        <g className="omni-arm-left-upper">
          <path
            d="m44 133-20 15-9 47 21 7 17-44Z"
            fill={`url(#${ids.armor})`}
            stroke="#020617"
            strokeWidth="6"
            strokeLinejoin="round"
          />
          <path d="m27 151 18-8 5 17-22 12Z" fill="var(--robot-accent)" />
        </g>
        <g className="omni-hand-left">
          <circle cx="25" cy="202" r="13" fill="#1e293b" stroke="#020617" strokeWidth="5" />
          <circle cx="25" cy="202" r="4.5" fill="var(--robot-glow)" opacity="0.85" />
        </g>
      </g>

      {/* Right Arm */}
      <g className="omni-arm-right">
        <g className="omni-arm-right-upper">
          <path
            d="m136 133 20 15 9 47-21 7-17-44Z"
            fill={`url(#${ids.armor})`}
            stroke="#020617"
            strokeWidth="6"
            strokeLinejoin="round"
          />
          <path d="m153 151-18-8-5 17 22 12Z" fill="var(--robot-accent)" />
        </g>
        <g className="omni-hand-right">
          <circle cx="155" cy="202" r="13" fill="#1e293b" stroke="#020617" strokeWidth="5" />
          <circle cx="155" cy="202" r="4.5" fill="var(--robot-glow)" opacity="0.85" />
        </g>
      </g>

      {/* Legs */}
      <g className="omni-leg-left">
        <path
          d="M61 195h27l-5 39-29 3-5-16Z"
          fill={`url(#${ids.armor})`}
          stroke="#020617"
          strokeWidth="6"
          strokeLinejoin="round"
        />
        <path d="m58 207 25-3-2 17-27 2Z" fill="var(--robot-accent)" />
        <g className="omni-foot-left">
          <path d="M54 226h30l5 13H45Z" fill="#111827" stroke="#020617" strokeWidth="5" strokeLinejoin="round" />
        </g>
      </g>
      <g className="omni-leg-right">
        <path
          d="M119 195H92l5 39 29 3 5-16Z"
          fill={`url(#${ids.armor})`}
          stroke="#020617"
          strokeWidth="6"
          strokeLinejoin="round"
        />
        <path d="m122 207-25-3 2 17 27 2Z" fill="var(--robot-accent)" />
        <g className="omni-foot-right">
          <path d="M126 226H96l-5 13h44Z" fill="#111827" stroke="#020617" strokeWidth="5" strokeLinejoin="round" />
        </g>
      </g>
    </>
  );
}

function CyberNekoCharacter({ ids }: { ids: SvgIds }) {
  return (
    <>
      {/* Animated Cyber Cat Tail behind body */}
      <g className="omni-neko-tail">
        <path
          d="M114 190 C142 192 162 174 158 148 C156 136 164 128 168 134"
          fill="none"
          stroke="#020617"
          strokeWidth="12"
          strokeLinecap="round"
        />
        <path
          d="M114 190 C142 192 162 174 158 148 C156 136 164 128 168 134"
          fill="none"
          stroke="var(--robot-accent)"
          strokeWidth="5"
          strokeLinecap="round"
        />
        <circle cx="168" cy="134" r="5" fill="var(--robot-glow)" />
      </g>

      {/* Head Group */}
      <g className="omni-robot-head">
        {/* Left Cyber Cat Ear */}
        <g className="omni-robot-antenna-left">
          <path
            d="M44 68 L30 18 L75 49 Z"
            fill={`url(#${ids.armor})`}
            stroke="#020617"
            strokeWidth="5.5"
            strokeLinejoin="round"
          />
          <path
            d="M47 59 L39 30 L66 49 Z"
            fill="var(--robot-glow)"
            opacity="0.92"
           
          />
        </g>

        {/* Right Cyber Cat Ear */}
        <g className="omni-robot-antenna-right">
          <path
            d="M136 68 L150 18 L105 49 Z"
            fill={`url(#${ids.armor})`}
            stroke="#020617"
            strokeWidth="5.5"
            strokeLinejoin="round"
          />
          <path
            d="M133 59 L141 30 L114 49 Z"
            fill="var(--robot-glow)"
            opacity="0.92"
           
          />
        </g>

        {/* Round Cute Cat Head Shell */}
        <rect
          x="34"
          y="46"
          width="112"
          height="78"
          rx="39"
          fill={`url(#${ids.armor})`}
          stroke="#020617"
          strokeWidth="6"
        />
        <path
          d="M52 51c12-4 64-4 76 0"
          stroke={`url(#${ids.specular})`}
          strokeWidth="3"
          strokeLinecap="round"
          fill="none"
        />

        {/* Neon Cheek Whiskers */}
        <g stroke="var(--robot-glow)" strokeWidth="2.4" strokeLinecap="round" opacity="0.9">
          <line x1="22" y1="84" x2="38" y2="86" />
          <line x1="24" y1="95" x2="39" y2="94" />
          <line x1="158" y1="84" x2="142" y2="86" />
          <line x1="156" y1="95" x2="141" y2="94" />
        </g>

        {/* Rounded Cat Visor */}
        <rect
          x="46"
          y="61"
          width="88"
          height="54"
          rx="25"
          fill={`url(#${ids.visorBg})`}
          stroke="var(--robot-accent)"
          strokeWidth="4.5"
        />

        {/* Scanner Beam */}
        <g className="omni-robot-scanner-beam">
          <line
            x1="54"
            y1="88"
            x2="126"
            y2="88"
            stroke="var(--robot-glow)"
            strokeWidth="2.5"
            strokeLinecap="round"
           
            opacity="0"
          />
        </g>

        {/* Cute Expressive Cat Eyes */}
        <g className="omni-robot-eyes">
          <g className="omni-robot-eye-left">
            <ellipse cx="70" cy="85" rx="12" ry="13.5" fill={`url(#${ids.visor})`} />
            <circle className="omni-robot-pupil-left" cx="73" cy="81" r="3.5" fill="#ffffff" />
            <circle cx="65" cy="91" r="1.6" fill="#ffffff" opacity="0.7" />
          </g>
          <g className="omni-robot-eye-right">
            <ellipse cx="110" cy="85" rx="12" ry="13.5" fill={`url(#${ids.visor})`} />
            <circle className="omni-robot-pupil-right" cx="113" cy="81" r="3.5" fill="#ffffff" />
            <circle cx="105" cy="91" r="1.6" fill="#ffffff" opacity="0.7" />
          </g>
        </g>

        {/* Cute Cat :3 Mouth */}
        <path
          d="M82 101 Q86 106 90 101 Q94 106 98 101"
          fill="none"
          stroke="var(--robot-glow)"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />

        {/* Forehead Gem */}
        <polygon
          className="omni-robot-forehead"
          points="90,48 97,55 90,61 83,55"
          fill="var(--robot-glow)"
         
        />
      </g>

      {/* Agile Neko Body + Cyber Collar Bell */}
      <g className="omni-robot-body">
        <path
          d="M62 121 h56 l16 28 -11 50 H57 l-11-50 Z"
          fill={`url(#${ids.armor})`}
          stroke="#020617"
          strokeWidth="6"
          strokeLinejoin="round"
        />
        {/* Collar Band */}
        <path d="M58 124 Q90 137 122 124" fill="none" stroke="var(--robot-accent)" strokeWidth="7" strokeLinecap="round" />

        {/* Collar Bell Arc Reactor */}
        <circle cx="90" cy="145" r="14" fill="#020617" stroke="var(--robot-accent)" strokeWidth="4.5" />
        <circle
          className="omni-robot-core-aura"
          cx="90"
          cy="145"
          r="10"
          fill="none"
          stroke="var(--robot-glow)"
          strokeWidth="1.5"
          strokeDasharray="4 2"
          opacity="0.85"
        />
        <circle
          className="omni-robot-core"
          cx="90"
          cy="145"
          r="6.5"
          fill="var(--robot-glow)"
         
        />

        {/* Belly Accent Stripes */}
        <g className="omni-robot-chest-lights">
          <path d="M74 172 Q90 177 106 172" fill="none" stroke="var(--robot-accent)" strokeWidth="3.5" strokeLinecap="round" />
          <path d="M77 183 Q90 187 103 183" fill="none" stroke="var(--robot-glow)" strokeWidth="3" strokeLinecap="round" />
        </g>
      </g>

      {/* Left Arm & Cyber Paw */}
      <g className="omni-arm-left">
        <g className="omni-arm-left-upper">
          <path
            d="M47 132 C31 142 22 162 20 186 L40 191 C44 170 49 156 56 144 Z"
            fill={`url(#${ids.armor})`}
            stroke="#020617"
            strokeWidth="5.5"
            strokeLinejoin="round"
          />
          <path d="M26 164 L44 159 L42 172 L24 176 Z" fill="var(--robot-accent)" />
        </g>
        <g className="omni-hand-left">
          <circle cx="28" cy="197" r="13.5" fill="#1e293b" stroke="#020617" strokeWidth="5" />
          <circle cx="28" cy="199" r="4.2" fill="var(--robot-glow)" />
          <circle cx="22" cy="192" r="2" fill="var(--robot-glow)" />
          <circle cx="28" cy="190" r="2" fill="var(--robot-glow)" />
          <circle cx="34" cy="192" r="2" fill="var(--robot-glow)" />
        </g>
      </g>

      {/* Right Arm & Cyber Paw */}
      <g className="omni-arm-right">
        <g className="omni-arm-right-upper">
          <path
            d="M133 132 C149 142 158 162 160 186 L140 191 C136 170 131 156 124 144 Z"
            fill={`url(#${ids.armor})`}
            stroke="#020617"
            strokeWidth="5.5"
            strokeLinejoin="round"
          />
          <path d="M154 164 L136 159 L138 172 L156 176 Z" fill="var(--robot-accent)" />
        </g>
        <g className="omni-hand-right">
          <circle cx="152" cy="197" r="13.5" fill="#1e293b" stroke="#020617" strokeWidth="5" />
          <circle cx="152" cy="199" r="4.2" fill="var(--robot-glow)" />
          <circle cx="146" cy="192" r="2" fill="var(--robot-glow)" />
          <circle cx="152" cy="190" r="2" fill="var(--robot-glow)" />
          <circle cx="158" cy="192" r="2" fill="var(--robot-glow)" />
        </g>
      </g>

      {/* Nimble Cat Legs */}
      <g className="omni-leg-left">
        <path
          d="M61 196 h24 l-3 34 -24 2 -4-14 Z"
          fill={`url(#${ids.armor})`}
          stroke="#020617"
          strokeWidth="5.5"
          strokeLinejoin="round"
        />
        <g className="omni-foot-left">
          <rect x="49" y="222" width="35" height="14" rx="7" fill="#111827" stroke="#020617" strokeWidth="4.5" />
          <line x1="57" y1="229" x2="75" y2="229" stroke="var(--robot-accent)" strokeWidth="3" strokeLinecap="round" />
        </g>
      </g>
      <g className="omni-leg-right">
        <path
          d="M119 196 h-24 l3 34 24 2 4-14 Z"
          fill={`url(#${ids.armor})`}
          stroke="#020617"
          strokeWidth="5.5"
          strokeLinejoin="round"
        />
        <g className="omni-foot-right">
          <rect x="96" y="222" width="35" height="14" rx="7" fill="#111827" stroke="#020617" strokeWidth="4.5" />
          <line x1="105" y1="229" x2="123" y2="229" stroke="var(--robot-accent)" strokeWidth="3" strokeLinecap="round" />
        </g>
      </g>
    </>
  );
}

function AstroBotCharacter({ ids }: { ids: SvgIds }) {
  return (
    <>
      {/* Space Jetpack behind torso */}
      <g className="omni-robot-body">
        <rect x="47" y="128" width="86" height="58" rx="16" fill="#1e293b" stroke="#020617" strokeWidth="5.5" />
        <ellipse cx="62" cy="190" rx="8" ry="5" fill="var(--robot-glow)" opacity="0.7" />
        <ellipse cx="118" cy="190" rx="8" ry="5" fill="var(--robot-glow)" opacity="0.7" />
      </g>

      {/* Astronaut Bubble Helmet Head */}
      <g className="omni-robot-head">
        {/* Twin Satellite Radar Antennas */}
        <g className="omni-robot-antenna-left">
          <line x1="50" y1="48" x2="36" y2="20" stroke="#020617" strokeWidth="5.5" strokeLinecap="round" />
          <line x1="50" y1="48" x2="36" y2="20" stroke="#cbd5e1" strokeWidth="2.5" strokeLinecap="round" />
          <circle cx="35" cy="17" r="6" fill="var(--robot-accent)" stroke="#020617" strokeWidth="3" />
          <circle cx="35" cy="17" r="2.5" fill="var(--robot-glow)" />
        </g>
        <g className="omni-robot-antenna-right">
          <line x1="130" y1="48" x2="144" y2="20" stroke="#020617" strokeWidth="5.5" strokeLinecap="round" />
          <line x1="130" y1="48" x2="144" y2="20" stroke="#cbd5e1" strokeWidth="2.5" strokeLinecap="round" />
          <circle cx="145" cy="17" r="6" fill="var(--robot-accent)" stroke="#020617" strokeWidth="3" />
          <circle cx="145" cy="17" r="2.5" fill="var(--robot-glow)" />
        </g>

        {/* Helmet Ear Comms Pods */}
        <rect x="27" y="68" width="16" height="34" rx="7" fill="var(--robot-accent)" stroke="#020617" strokeWidth="5" />
        <rect x="137" y="68" width="16" height="34" rx="7" fill="var(--robot-accent)" stroke="#020617" strokeWidth="5" />

        {/* Big Round White-Titanium Astronaut Helmet */}
        <ellipse
          cx="90"
          cy="83"
          rx="53"
          ry="46"
          fill={`url(#${ids.armorLight})`}
          stroke="#020617"
          strokeWidth="6"
        />
        {/* Helmet Top Specular Glint */}
        <path
          d="M54 51 C68 41 112 41 126 51"
          stroke="#ffffff"
          strokeWidth="4"
          strokeLinecap="round"
          fill="none"
          opacity="0.85"
        />

        {/* Panoramic Dark Visor Glass */}
        <rect
          x="45"
          y="55"
          width="90"
          height="56"
          rx="27"
          fill={`url(#${ids.visorBg})`}
          stroke="var(--robot-accent)"
          strokeWidth="4.5"
        />
        {/* Visor Glass Curved Highlight */}
        <path
          d="M58 64 C66 59 78 59 84 62"
          stroke="#ffffff"
          strokeWidth="3"
          strokeLinecap="round"
          opacity="0.35"
          fill="none"
        />

        {/* Scanner Beam */}
        <g className="omni-robot-scanner-beam">
          <line
            x1="52"
            y1="84"
            x2="128"
            y2="84"
            stroke="var(--robot-glow)"
            strokeWidth="2.5"
            strokeLinecap="round"
           
            opacity="0"
          />
        </g>

        {/* Adorable Round Glowing Space Eyes */}
        <g className="omni-robot-eyes">
          <g className="omni-robot-eye-left">
            <circle cx="71" cy="83" r="11.5" fill={`url(#${ids.visor})`} />
            <circle className="omni-robot-pupil-left" cx="74" cy="79" r="3.6" fill="#ffffff" />
          </g>
          <g className="omni-robot-eye-right">
            <circle cx="109" cy="83" r="11.5" fill={`url(#${ids.visor})`} />
            <circle className="omni-robot-pupil-right" cx="112" cy="79" r="3.6" fill="#ffffff" />
          </g>
        </g>

        {/* Friendly Smile */}
        <path
          d="M82 97 Q90 103 98 97"
          fill="none"
          stroke="var(--robot-glow)"
          strokeWidth="2.8"
          strokeLinecap="round"
        />

        {/* Helmet Forehead Beacon */}
        <rect
          className="omni-robot-forehead"
          x="79"
          y="42"
          width="22"
          height="7"
          rx="3.5"
          fill="var(--robot-glow)"
         
        />
      </g>

      {/* Spacesuit Torso */}
      <g className="omni-robot-body">
        <rect
          x="53"
          y="124"
          width="74"
          height="74"
          rx="24"
          fill={`url(#${ids.armorLight})`}
          stroke="#020617"
          strokeWidth="6"
        />
        {/* Harness Straps */}
        <path d="M68 126 V196 M112 126 V196" stroke="#334155" strokeWidth="6" />
        {/* Chest Control Module */}
        <rect x="64" y="137" width="52" height="44" rx="12" fill="#0f172a" stroke="#020617" strokeWidth="4" />

        {/* Central Space Core */}
        <circle cx="90" cy="155" r="12" fill="#020617" stroke="var(--robot-accent)" strokeWidth="4" />
        <circle
          className="omni-robot-core-aura"
          cx="90"
          cy="155"
          r="8.5"
          fill="none"
          stroke="var(--robot-glow)"
          strokeWidth="1.5"
          strokeDasharray="3 2"
        />
        <circle
          className="omni-robot-core"
          cx="90"
          cy="155"
          r="5.5"
          fill="var(--robot-glow)"
         
        />

        {/* Telemetry Status Lights */}
        <g className="omni-robot-chest-lights">
          <circle cx="75" cy="173" r="2.6" fill="var(--robot-glow)" />
          <circle cx="90" cy="173" r="2.6" fill="var(--robot-accent)" />
          <circle cx="105" cy="173" r="2.6" fill="var(--robot-glow)" />
        </g>
      </g>

      {/* Puffy Spacesuit Arms */}
      <g className="omni-arm-left">
        <g className="omni-arm-left-upper">
          <path
            d="M49 134 C31 140 20 160 19 186 L42 190 C44 170 49 156 56 146 Z"
            fill={`url(#${ids.armorLight})`}
            stroke="#020617"
            strokeWidth="5.5"
            strokeLinejoin="round"
          />
          <line x1="25" y1="164" x2="43" y2="168" stroke="var(--robot-accent)" strokeWidth="6" strokeLinecap="round" />
        </g>
        <g className="omni-hand-left">
          <circle cx="29" cy="197" r="13.5" fill="var(--robot-accent)" stroke="#020617" strokeWidth="5" />
          <circle cx="29" cy="197" r="4.5" fill="var(--robot-glow)" />
        </g>
      </g>

      <g className="omni-arm-right">
        <g className="omni-arm-right-upper">
          <path
            d="M131 134 C149 140 160 160 161 186 L138 190 C136 170 131 156 124 146 Z"
            fill={`url(#${ids.armorLight})`}
            stroke="#020617"
            strokeWidth="5.5"
            strokeLinejoin="round"
          />
          <line x1="155" y1="164" x2="137" y2="168" stroke="var(--robot-accent)" strokeWidth="6" strokeLinecap="round" />
        </g>
        <g className="omni-hand-right">
          <circle cx="151" cy="197" r="13.5" fill="var(--robot-accent)" stroke="#020617" strokeWidth="5" />
          <circle cx="151" cy="197" r="4.5" fill="var(--robot-glow)" />
        </g>
      </g>

      {/* Space Hover Boots */}
      <g className="omni-leg-left">
        <rect x="59" y="194" width="25" height="30" rx="10" fill={`url(#${ids.armorLight})`} stroke="#020617" strokeWidth="5.5" />
        <g className="omni-foot-left">
          <rect x="49" y="218" width="38" height="17" rx="8" fill="#1e293b" stroke="#020617" strokeWidth="5" />
          <line x1="56" y1="229" x2="80" y2="229" stroke="var(--robot-glow)" strokeWidth="3" strokeLinecap="round" />
        </g>
      </g>
      <g className="omni-leg-right">
        <rect x="96" y="194" width="25" height="30" rx="10" fill={`url(#${ids.armorLight})`} stroke="#020617" strokeWidth="5.5" />
        <g className="omni-foot-right">
          <rect x="93" y="218" width="38" height="17" rx="8" fill="#1e293b" stroke="#020617" strokeWidth="5" />
          <line x1="100" y1="229" x2="124" y2="229" stroke="var(--robot-glow)" strokeWidth="3" strokeLinecap="round" />
        </g>
      </g>
    </>
  );
}

function CyberOwlCharacter({ ids }: { ids: SvgIds }) {
  return (
    <>
      {/* Owl Head */}
      <g className="omni-robot-head">
        {/* Swept Cyber Owl Ear-Tufts */}
        <g className="omni-robot-antenna-left">
          <path
            d="M46 62 L24 24 L42 28 L66 47 Z"
            fill={`url(#${ids.armor})`}
            stroke="#020617"
            strokeWidth="5"
            strokeLinejoin="round"
          />
          <path d="M35 32 L54 48 L45 53 Z" fill="var(--robot-glow)" />
        </g>
        <g className="omni-robot-antenna-right">
          <path
            d="M134 62 L156 24 L138 28 L114 47 Z"
            fill={`url(#${ids.armor})`}
            stroke="#020617"
            strokeWidth="5"
            strokeLinejoin="round"
          />
          <path d="M145 32 L126 48 L135 53 Z" fill="var(--robot-glow)" />
        </g>

        {/* Rounded Owl Cranium */}
        <rect
          x="35"
          y="42"
          width="110"
          height="82"
          rx="41"
          fill={`url(#${ids.armor})`}
          stroke="#020617"
          strokeWidth="6"
        />

        {/* Iconic Twin-Disc Owl Visor Mask */}
        <path
          d="M46 82 C46 57 82 54 90 73 C98 54 134 57 134 82 C134 107 104 117 90 107 C76 117 46 107 46 82 Z"
          fill={`url(#${ids.visorBg})`}
          stroke="var(--robot-accent)"
          strokeWidth="4.5"
          strokeLinejoin="round"
        />

        {/* Scanner Beam */}
        <g className="omni-robot-scanner-beam">
          <line
            x1="50"
            y1="84"
            x2="130"
            y2="84"
            stroke="var(--robot-glow)"
            strokeWidth="2.5"
            strokeLinecap="round"
           
            opacity="0"
          />
        </g>

        {/* Large Wise Optical Owl Eyes */}
        <g className="omni-robot-eyes">
          <g className="omni-robot-eye-left">
            <circle cx="69" cy="83" r="15" fill="none" stroke="var(--robot-accent)" strokeWidth="2.5" opacity="0.7" />
            <circle cx="69" cy="83" r="11" fill={`url(#${ids.visor})`} />
            <circle className="omni-robot-pupil-left" cx="72" cy="80" r="3.5" fill="#ffffff" />
          </g>
          <g className="omni-robot-eye-right">
            <circle cx="111" cy="83" r="15" fill="none" stroke="var(--robot-accent)" strokeWidth="2.5" opacity="0.7" />
            <circle cx="111" cy="83" r="11" fill={`url(#${ids.visor})`} />
            <circle className="omni-robot-pupil-right" cx="114" cy="80" r="3.5" fill="#ffffff" />
          </g>
        </g>

        {/* Diamond Cyber Beak */}
        <polygon
          points="90,88 98,98 90,108 82,98"
          fill="var(--robot-accent)"
          stroke="#020617"
          strokeWidth="3.5"
          strokeLinejoin="round"
        />

        {/* Forehead Wisdom Chevron */}
        <path
          className="omni-robot-forehead"
          d="M78 51 L90 59 L102 51"
          fill="none"
          stroke="var(--robot-glow)"
          strokeWidth="4"
          strokeLinecap="round"
          strokeLinejoin="round"
         
        />
      </g>

      {/* Plump Aerodynamic Owl Torso */}
      <g className="omni-robot-body">
        <path
          d="M55 119 C45 148 49 188 68 205 H112 C131 188 135 148 125 119 Z"
          fill={`url(#${ids.armor})`}
          stroke="#020617"
          strokeWidth="6"
          strokeLinejoin="round"
        />
        <ellipse cx="90" cy="166" rx="28" ry="32" fill="#1e293b" stroke="#020617" strokeWidth="3.5" />

        {/* Wisdom Arc Core */}
        <circle cx="90" cy="147" r="13.5" fill="#020617" stroke="var(--robot-accent)" strokeWidth="4.5" />
        <circle
          className="omni-robot-core-aura"
          cx="90"
          cy="147"
          r="9.5"
          fill="none"
          stroke="var(--robot-glow)"
          strokeWidth="1.5"
          strokeDasharray="4 2"
        />
        <circle
          className="omni-robot-core"
          cx="90"
          cy="147"
          r="6"
          fill="var(--robot-glow)"
         
        />

        {/* Cyber Chest Feather Chevrons */}
        <g className="omni-robot-chest-lights" fill="none" stroke="var(--robot-accent)" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M74 170 L82 176 L90 170 L98 176 L106 170" />
          <path d="M78 183 L86 189 L94 183 L102 189" stroke="var(--robot-glow)" />
        </g>
      </g>

      {/* Left Cyber Wing-Arm */}
      <g className="omni-arm-left">
        <g className="omni-arm-left-upper">
          <path
            d="M52 126 C26 136 14 164 16 196 L38 192 C44 174 49 156 56 142 Z"
            fill={`url(#${ids.armor})`}
            stroke="#020617"
            strokeWidth="5.5"
            strokeLinejoin="round"
          />
          <path d="M23 156 L44 148 L41 164 L20 172 Z" fill="var(--robot-accent)" />
        </g>
        <g className="omni-hand-left">
          <path
            d="M17 192 L29 212 L38 194 Z"
            fill="var(--robot-accent)"
            stroke="#020617"
            strokeWidth="4.5"
            strokeLinejoin="round"
          />
          <circle cx="28" cy="197" r="4" fill="var(--robot-glow)" />
        </g>
      </g>

      {/* Right Cyber Wing-Arm */}
      <g className="omni-arm-right">
        <g className="omni-arm-right-upper">
          <path
            d="M128 126 C154 136 166 164 164 196 L142 192 C136 174 131 156 124 142 Z"
            fill={`url(#${ids.armor})`}
            stroke="#020617"
            strokeWidth="5.5"
            strokeLinejoin="round"
          />
          <path d="M157 156 L136 148 L139 164 L160 172 Z" fill="var(--robot-accent)" />
        </g>
        <g className="omni-hand-right">
          <path
            d="M163 192 L151 212 L142 194 Z"
            fill="var(--robot-accent)"
            stroke="#020617"
            strokeWidth="4.5"
            strokeLinejoin="round"
          />
          <circle cx="152" cy="197" r="4" fill="var(--robot-glow)" />
        </g>
      </g>

      {/* Mechanical Owl Talons */}
      <g className="omni-leg-left">
        <rect x="64" y="201" width="17" height="20" rx="6" fill="#334155" stroke="#020617" strokeWidth="4.5" />
        <g className="omni-foot-left">
          <path d="M56 226 L67 219 L72 228 L77 219 L86 226" fill="none" stroke="var(--robot-accent)" strokeWidth="6" strokeLinecap="round" strokeLinejoin="round" />
        </g>
      </g>
      <g className="omni-leg-right">
        <rect x="99" y="201" width="17" height="20" rx="6" fill="#334155" stroke="#020617" strokeWidth="4.5" />
        <g className="omni-foot-right">
          <path d="M94 226 L103 219 L108 228 L113 219 L124 226" fill="none" stroke="var(--robot-accent)" strokeWidth="6" strokeLinecap="round" strokeLinejoin="round" />
        </g>
      </g>
    </>
  );
}

function HoloSpriteCharacter({ ids }: { ids: SvgIds }) {
  return (
    <>
      {/* Head with Floating Halo & Cyber Hood */}
      <g className="omni-robot-head">
        {/* Floating Energy Halo Ring */}
        <g className="omni-sprite-halo">
          <ellipse
            className="omni-robot-forehead"
            cx="90"
            cy="22"
            rx="34"
            ry="7.5"
            fill="none"
            stroke="var(--robot-glow)"
            strokeWidth="4"
           
          />
        </g>

        {/* Floating Side Energy Wings */}
        <g className="omni-robot-antenna-left">
          <path
            d="M36 68 C22 52 24 38 40 44 C34 52 38 60 44 65 Z"
            fill="var(--robot-glow)"
            stroke="#020617"
            strokeWidth="3.5"
           
          />
        </g>
        <g className="omni-robot-antenna-right">
          <path
            d="M144 68 C158 52 156 38 140 44 C146 52 142 60 136 65 Z"
            fill="var(--robot-glow)"
            stroke="#020617"
            strokeWidth="3.5"
           
          />
        </g>

        {/* Smooth Rounded Sprite Hood */}
        <path
          d="M38 92 C38 48 58 38 90 38 C122 38 142 48 142 92 C142 117 118 127 90 127 C62 127 38 117 38 92 Z"
          fill={`url(#${ids.holoBody})`}
          stroke="#020617"
          strokeWidth="6"
        />
        <path
          d="M58 47 C72 41 108 41 122 47"
          stroke="#ffffff"
          strokeWidth="3.5"
          strokeLinecap="round"
          fill="none"
          opacity="0.65"
        />

        {/* Soft Curved Face Screen */}
        <rect
          x="48"
          y="58"
          width="84"
          height="55"
          rx="27"
          fill={`url(#${ids.visorBg})`}
          stroke="var(--robot-accent)"
          strokeWidth="4.5"
        />

        {/* Scanner Beam */}
        <g className="omni-robot-scanner-beam">
          <line
            x1="54"
            y1="85"
            x2="126"
            y2="85"
            stroke="var(--robot-glow)"
            strokeWidth="2.5"
            strokeLinecap="round"
           
            opacity="0"
          />
        </g>

        {/* Expressive Joyful Sprite Eyes */}
        <g className="omni-robot-eyes">
          <g className="omni-robot-eye-left">
            <rect x="61" y="72" width="18" height="22" rx="9" fill={`url(#${ids.visor})`} />
            <circle className="omni-robot-pupil-left" cx="72" cy="79" r="3.4" fill="#ffffff" />
          </g>
          <g className="omni-robot-eye-right">
            <rect x="101" y="72" width="18" height="22" rx="9" fill={`url(#${ids.visor})`} />
            <circle className="omni-robot-pupil-right" cx="112" cy="79" r="3.4" fill="#ffffff" />
          </g>
        </g>

        {/* Cute Gentle Smile */}
        <path
          d="M84 100 Q90 105 96 100"
          fill="none"
          stroke="var(--robot-glow)"
          strokeWidth="2.5"
          strokeLinecap="round"
        />
      </g>

      {/* Flowing Holographic Mantle Body */}
      <g className="omni-robot-body">
        <path
          d="M52 121 H128 C139 152 138 190 127 216 Q114 203 103 217 Q90 229 77 217 Q66 203 53 216 C42 190 41 152 52 121 Z"
          fill={`url(#${ids.holoBody})`}
          stroke="#020617"
          strokeWidth="6"
          strokeLinejoin="round"
        />
        {/* Glowing Neon Cloak Hem */}
        <path
          d="M55 207 Q66 196 77 208 Q90 219 103 208 Q114 196 125 207"
          fill="none"
          stroke="var(--robot-glow)"
          strokeWidth="3.5"
          strokeLinecap="round"
         
        />

        {/* Floating Star-Crystal Core */}
        <circle cx="90" cy="158" r="15" fill="#020617" stroke="var(--robot-accent)" strokeWidth="4" />
        <circle
          className="omni-robot-core-aura"
          cx="90"
          cy="158"
          r="11"
          fill="none"
          stroke="var(--robot-glow)"
          strokeWidth="1.6"
          strokeDasharray="4 3"
        />
        <polygon
          className="omni-robot-core"
          points="90,149 95,158 90,167 85,158"
          fill="var(--robot-glow)"
         
        />

        {/* Floating Magic Rune Dots */}
        <g className="omni-robot-chest-lights">
          <circle cx="72" cy="186" r="2.5" fill="var(--robot-glow)" />
          <circle cx="90" cy="190" r="3" fill="var(--robot-accent)" />
          <circle cx="108" cy="186" r="2.5" fill="var(--robot-glow)" />
        </g>
      </g>

      {/* Detached Levitating Energy Orb Arms */}
      <g className="omni-arm-left">
        <g className="omni-arm-left-upper">
          <path
            d="M44 138 C32 146 26 158 25 170"
            fill="none"
            stroke="var(--robot-accent)"
            strokeWidth="6"
            strokeLinecap="round"
            opacity="0.7"
          />
        </g>
        <g className="omni-hand-left">
          <circle cx="25" cy="186" r="13" fill="#0f172a" stroke="var(--robot-accent)" strokeWidth="4.5" />
          <circle cx="25" cy="186" r="5.5" fill="var(--robot-glow)" />
        </g>
      </g>

      <g className="omni-arm-right">
        <g className="omni-arm-right-upper">
          <path
            d="M136 138 C148 146 154 158 155 170"
            fill="none"
            stroke="var(--robot-accent)"
            strokeWidth="6"
            strokeLinecap="round"
            opacity="0.7"
          />
        </g>
        <g className="omni-hand-right">
          <circle cx="155" cy="186" r="13" fill="#0f172a" stroke="var(--robot-accent)" strokeWidth="4.5" />
          <circle cx="155" cy="186" r="5.5" fill="var(--robot-glow)" />
        </g>
      </g>

      {/* Subtle Floating Energy Wisps below cloak */}
      <g className="omni-leg-left">
        <circle cx="72" cy="227" r="4" fill="var(--robot-glow)" opacity="0.7" />
      </g>
      <g className="omni-leg-right">
        <circle cx="108" cy="227" r="4" fill="var(--robot-glow)" opacity="0.7" />
      </g>
    </>
  );
}

function OmniRobotComponent({
  theme,
  characterId = "omni",
  className = "",
  animated = false,
  activity = "idle",
  danceTempo = 1,
  danceBpm = 104,
  grooveStyle = "pop",
}: OmniRobotProps) {
  const rawId = useId();
  const safeId = rawId.replace(/:/g, "");
  const ids: SvgIds = {
    armor: `${safeId}-armor`,
    armorLight: `${safeId}-armor-light`,
    specular: `${safeId}-specular`,
    visor: `${safeId}-visor`,
    visorBg: `${safeId}-visor-bg`,
    holoBody: `${safeId}-holo-body`,
    glow: `${safeId}-glow`,
  };

  const themeClass =
    robotThemeClassById[theme.id] ?? "omni-robot-theme-blue";
  const danceStyleClass =
    animated && activity === "dancing" ? `omni-dance-${grooveStyle}` : "";
  const animationClass = animated
    ? `omni-robot-animated omni-robot-${activity} ${danceStyleClass}`.trim()
    : "";
  const clampedBpm = Math.min(160, Math.max(56, danceBpm || 104));
  const beatSeconds = (60 / clampedBpm).toFixed(3);
  const barSeconds = (120 / clampedBpm).toFixed(3);
  const clampedTempo = Math.min(1.5, Math.max(0.55, danceTempo));
  const svgStyle =
    animated && activity === "dancing"
      ? ({
          "--dance-speed": String(clampedTempo),
          "--dance-beat-s": `${beatSeconds}s`,
          "--dance-bar-s": `${barSeconds}s`,
        } as CSSProperties)
      : undefined;

  return (
    <svg
      viewBox="0 0 180 250"
      role="img"
      aria-label={`Karakter ${characterId} dengan warna ${theme.label}`}
      style={svgStyle}
      className={`${themeClass} ${animationClass} ${className}`.trim()}
    >
      <defs>
        <linearGradient id={ids.armor} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#475569" />
          <stop offset="25%" stopColor="#334155" />
          <stop offset="60%" stopColor="#0f172a" />
          <stop offset="100%" stopColor="#020617" />
        </linearGradient>
        <linearGradient id={ids.armorLight} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#f8fafc" />
          <stop offset="45%" stopColor="#e2e8f0" />
          <stop offset="85%" stopColor="#94a3b8" />
          <stop offset="100%" stopColor="#64748b" />
        </linearGradient>
        <linearGradient id={ids.holoBody} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#334155" />
          <stop offset="55%" stopColor="#1e293b" />
          <stop offset="100%" stopColor="var(--robot-accent)" stopOpacity="0.82" />
        </linearGradient>
        <linearGradient id={ids.specular} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#94a3b8" stopOpacity="0.8" />
          <stop offset="50%" stopColor="#334155" stopOpacity="0.3" />
          <stop offset="100%" stopColor="#0f172a" stopOpacity="0" />
        </linearGradient>
        <linearGradient id={ids.visor} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#f0f9ff" />
          <stop offset="35%" stopColor="var(--robot-glow)" />
          <stop offset="100%" stopColor="var(--robot-accent)" />
        </linearGradient>
        <linearGradient id={ids.visorBg} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#040d1a" />
          <stop offset="100%" stopColor="#020617" />
        </linearGradient>
      </defs>

      {/* Dynamic Floating Shadow */}
      <ellipse
        className="omni-robot-shadow"
        cx="90"
        cy="239"
        rx="55"
        ry="8"
        fill="#020617"
      />

      {characterId === "neko" ? (
        <CyberNekoCharacter ids={ids} />
      ) : characterId === "astro" ? (
        <AstroBotCharacter ids={ids} />
      ) : characterId === "owl" ? (
        <CyberOwlCharacter ids={ids} />
      ) : characterId === "sprite" ? (
        <HoloSpriteCharacter ids={ids} />
      ) : (
        <OmniClassicCharacter ids={ids} />
      )}

      {/* Floating Neon Music Notes (shown smoothly only during Music Dance Mode) */}
      {animated && activity === "dancing" && (
        <g className="omni-music-notes" aria-hidden="true">
          {/* Left Eighth Note */}
          <g className="omni-music-note omni-music-note-1">
            <path
              d="M21 56 V36 L31 32 V40 L24 42.5 V56"
              fill="none"
              stroke="var(--robot-glow)"
              strokeWidth="2.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <ellipse cx="18.5" cy="57" rx="4.5" ry="3.2" transform="rotate(-18 18.5 57)" fill="var(--robot-glow)" />
          </g>
          {/* Top-Right Beamed Double Note */}
          <g className="omni-music-note omni-music-note-2">
            <path
              d="M150 48 V29 L164 25 V44"
              fill="none"
              stroke="var(--robot-glow)"
              strokeWidth="2.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <line x1="150" y1="34" x2="164" y2="30" stroke="var(--robot-accent)" strokeWidth="2.6" />
            <ellipse cx="147.5" cy="49" rx="4.2" ry="3" transform="rotate(-18 147.5 49)" fill="var(--robot-glow)" />
            <ellipse cx="161.5" cy="45" rx="4.2" ry="3" transform="rotate(-18 161.5 45)" fill="var(--robot-accent)" />
          </g>
          {/* Mid-Right Accent Note */}
          <g className="omni-music-note omni-music-note-3">
            <path
              d="M158 98 V81 L167 78"
              fill="none"
              stroke="var(--robot-accent)"
              strokeWidth="2.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <ellipse cx="155.5" cy="99" rx="4" ry="2.8" transform="rotate(-18 155.5 99)" fill="var(--robot-glow)" />
          </g>
        </g>
      )}
    </svg>
  );
}

export const OmniRobot = memo(OmniRobotComponent);
