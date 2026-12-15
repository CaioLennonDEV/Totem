export const PERSONAS_ENABLED = false;

export type PersonaId =
  | 'inovacao'
  | 'isa'
  | 'guto'
  | 'carioca'
  | 'nordestino'
  | 'mineiro'
  | 'futurista';

export interface PersonaOption {
  id: PersonaId;
  name: string;
  tagline: string;
  description: string;
  accentClass: string;
  glowHex: string;
  badgeText: string;
  stageBadge: string;
  icon: string;
  introVideoUrl?: string;
  videoRotationDeg?: number;
  model3dUrl?: string;
}

export const DEFAULT_PERSONA_ID: PersonaId = 'inovacao';

export const PERSONAS: PersonaOption[] = [
  {
    id: 'inovacao',
    name: 'Inovação',
    tagline: 'Ícone atual',
    description: 'Esfera reativa em tempo real — identidade padrão do Totem de Inovação.',
    accentClass: 'from-cyan-500/25 to-blue-600/25 border-cyan-400/50 text-cyan-200',
    glowHex: '#22d3ee',
    badgeText: 'Padrão',
    stageBadge: 'Partículas Ao Vivo',
    icon: '✨',
  },
  {
    id: 'isa',
    name: 'Isa',
    tagline: 'Apresentação em vídeo',
    description: 'Apresentação em vídeo da Isa pronta para interagir com o público.',
    accentClass: 'from-emerald-500/25 to-teal-600/25 border-emerald-400/50 text-emerald-200',
    glowHex: '#10b981',
    badgeText: 'Vídeo',
    stageBadge: 'Apresentação em Vídeo',
    icon: '👩‍💻',
    introVideoUrl: '/assets/personas/isa-apresentacao.mp4',
    videoRotationDeg: -90,
  },
  {
    id: 'guto',
    name: 'Guto',
    tagline: 'Voz masculina',
    description: 'Personagem masculino com voz firme e acolhedora (personalização em breve).',
    accentClass: 'from-sky-500/25 to-indigo-600/25 border-sky-400/50 text-sky-200',
    glowHex: '#38bdf8',
    badgeText: 'Em breve',
    stageBadge: 'Personagem • Voz Masculina',
    icon: '🧑🏽‍💼',
  },
  {
    id: 'carioca',
    name: 'Carioca',
    tagline: 'Avatar 3D • Descontraído',
    description: 'Jeito leve, bem-humorado e solto para deixar o papo mais informal.',
    accentClass: 'from-amber-500/25 to-orange-600/25 border-amber-400/50 text-amber-200',
    glowHex: '#f59e0b',
    badgeText: '3D',
    stageBadge: 'Avatar 3D Interativo',
    icon: '🏖️',
    model3dUrl: '/assets/personas/carioca-avatar.glb?v=2',
  },
  {
    id: 'nordestino',
    name: 'Nordestino',
    tagline: 'Acolhedor',
    description: 'Caloroso, expressivo e simpático para receber todo mundo com energia.',
    accentClass: 'from-rose-500/25 to-pink-600/25 border-rose-400/50 text-rose-200',
    glowHex: '#f43f5e',
    badgeText: 'Em breve',
    stageBadge: 'Sotaque • Estilo Nordestino',
    icon: '☀️',
  },
  {
    id: 'mineiro',
    name: 'Mineiro',
    tagline: 'Simpático',
    description: 'Tranquilo, próximo e acolhedor, no ritmo de uma boa prosa.',
    accentClass: 'from-lime-500/25 to-emerald-600/25 border-lime-400/50 text-lime-200',
    glowHex: '#84cc16',
    badgeText: 'Em breve',
    stageBadge: 'Sotaque • Estilo Mineiro',
    icon: '☕',
  },
  {
    id: 'futurista',
    name: 'Futurista',
    tagline: 'Assistente Sci-Fi',
    description: 'Interface direta e tecnológica com estética de inteligência artificial avançada.',
    accentClass: 'from-violet-500/25 to-fuchsia-600/25 border-violet-400/50 text-violet-200',
    glowHex: '#a855f7',
    badgeText: 'Em breve',
    stageBadge: 'Modo • Assistente Sci-Fi',
    icon: '🤖',
  },
];
