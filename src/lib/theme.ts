/** Dónde se guarda el modo elegido. Sin nada guardado, manda el del sistema. */
export const THEME_STORAGE_KEY = "pluto-theme";

export type Theme = "light" | "dark";

/**
 * Corre en el <head>, antes de pintar: pone la clase `dark` según lo guardado
 * o, si no hay nada, según el sistema. Así la página no parpadea en claro.
 */
export const THEME_INIT_SCRIPT = `(function(){try{var t=localStorage.getItem(${JSON.stringify(
  THEME_STORAGE_KEY,
)});var d=t==="dark"||(t!=="light"&&matchMedia("(prefers-color-scheme: dark)").matches);document.documentElement.classList.toggle("dark",d)}catch(e){}})()`;
