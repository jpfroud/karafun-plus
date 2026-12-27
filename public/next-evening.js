/* « Prochain karaoké » en toutes lettres, pour chaque page qui l'annonce : une
 * seule façon d'écrire la date. Écrit pour de vieux navigateurs de téléviseur
 * (ecran.js) : ni fonction fléchée, ni Intl. L'heure du bar n'est pas toujours celle du
 * téléphone : le jour et l'heure se lisent dans la date reçue, qui porte le
 * décalage du bar (lib/next-evening.js). */
(function (scope) {
  'use strict';
  var DAYS = ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi', 'dimanche'];
  var MONTHS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
  var DAYS_EN = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  var MONTHS_EN = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  var DATE = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):\d{2}([+-])(\d{2}):(\d{2})$/;
  var NIGHT_ENDS = 4; // avant 4 h, c'est encore la nuit d'avant : « ce soir » tromperait

  function hourText(hour, minute, lang) {
    var minutes = (minute < 10 ? '0' : '') + minute;
    if (lang === 'en') return (hour % 12 || 12) + (minute ? ':' + minutes : '') + '\u00a0' + (hour < 12 ? 'am' : 'pm');
    return hour + '\u00a0h' + (minute ? '\u00a0' + minutes : '');
  }
  // « vendredi 8 janvier, 21 h » ; « ce soir, 21 h » le jour même. Vide pour une
  // date passée ou illisible : elle ne s'affiche jamais.
  function when(iso, lang, now) {
    var part = DATE.exec(iso || ''), at = part ? Date.parse(iso) : NaN;
    if (!(at > now)) return '';
    var hour = Number(part[2]), offset = (part[4] === '-' ? -1 : 1) * (Number(part[5]) * 60 + Number(part[6])) * 60000;
    var time = hourText(hour, Number(part[3]), lang), here = new Date(now + offset), day = new Date(part[1] + 'T00:00:00Z');
    if (here.toISOString().slice(0, 10) === part[1] && here.getUTCHours() >= NIGHT_ENDS) {
      return (lang === 'en' ? (hour < 18 ? 'today' : 'tonight') : hour < 18 ? 'aujourd’hui' : 'ce soir') + ', ' + time;
    }
    var week = (day.getUTCDay() + 6) % 7, date = day.getUTCDate(), month = day.getUTCMonth();
    if (lang === 'en') return DAYS_EN[week] + ' ' + date + ' ' + MONTHS_EN[month] + ', ' + time;
    return DAYS[week] + ' ' + (date === 1 ? '1er' : date) + ' ' + MONTHS[month] + ', ' + time;
  }
  function line(iso, lang, now) {
    var text = when(iso, lang, now);
    return text && (lang === 'en' ? 'Next karaoke: ' : 'Prochain karaoké\u00a0: ') + text;
  }
  // « Tous les jeudis et vendredis », « Du mardi au samedi » : 0, lundi ; 6, dimanche.
  function weekly(days) {
    var names = days.map(function (day) { return DAYS[day]; }), last = names.length - 1;
    if (last < 0) return '';
    if (last === 6) return 'Tous les jours';
    if (last > 1 && days[last] - days[0] === last) return 'Du ' + names[0] + ' au ' + names[last];
    names = names.map(function (name) { return name + 's'; });
    return 'Tous les ' + (last ? names.slice(0, last).join(', ') + ' et ' + names[last] : names[0]);
  }
  scope.NextEvening = { when: when, line: line, weekly: weekly, hourText: hourText };
})(typeof window === 'object' ? window : module.exports);
