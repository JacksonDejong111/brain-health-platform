// Dependency-free i18n for the clinician workspace. One dictionary per language; t(key, vars)
// resolves the active language with English fallback; the choice persists in localStorage.
// NON-ENGLISH COPY IS DRAFT — clinical/UI wording needs professional localization review (same
// gate as the English copy). data-i18n / data-i18n-ph apply translations to static HTML.

export const LANGS = [
  { code: "en", label: "English" },
  { code: "es", label: "Español" },
  { code: "fr", label: "Français" },
  { code: "de", label: "Deutsch" },
];

const STR = {
  en: {
    signinSub: "Clinician workspace · cognitive screening",
    fldEmail: "Email", fldPassword: "Password", signIn: "Sign in",
    forgot: "Forgot password?", forgotLead: "Enter your email and we'll send a reset link.",
    sendReset: "Send reset link", backToSignin: "← Back to sign in",
    resetSub: "Choose a new password", newPassword: "New password", confirmPassword: "Confirm password", savePassword: "Save password",
    noteSecure: "Secure clinician access.", noteDev: "Prototype — dev mode.",
    loginFailed: "Sign-in failed.", resetSent: "If that email has an account, a reset link is on its way. Check your inbox.",
    resetSendErr: "Couldn't send the reset email.", pwShort: "Use at least 8 characters.",
    pwMismatch: "Those passwords don't match.", pwUpdated: "Password updated. Taking you to sign in…", pwUpdateErr: "Couldn't update the password.",
    workspace: "Workspace", navDashboard: "Dashboard", roleCareTeam: "Care team",
    dashTitle: "Patient screenings",
    dashSub: "Send a patient a secure link before their visit. Completed screenings appear here with an analysis.",
    exportCsv: "Export CSV", newScreening: "New screening", searchPh: "Search patients",
    thPatient: "Patient", thDate: "Date", thStatus: "Status", thRisk: "Risk", thAction: "Action",
    statTotal: "Total patients", statCompleted: "Completed", statAwaiting: "Awaiting", statElevated: "Elevated risk",
    chipCompleted: "Completed", chipAwaiting: "Awaiting",
    bandLow: "Low risk", bandSome: "Some risk factors", bandElev: "Elevated risk",
    actRoutine: "Routine monitoring", actPrimary: "Primary-care follow-up", actPrompt: "Prompt clinical evaluation", actAwaiting: "Awaiting completion",
    btnView: "View", btnCopyLink: "Copy link", btnCopied: "Copied", btnCopy: "Copy",
    emptyNoneTitle: "No screenings yet",
    emptyNoneBody: "Click <strong>New screening</strong> to register a patient and generate their secure questionnaire link.",
    emptyNoMatchTitle: "No matches", emptyNoMatchBody: "No patients match “{q}”.",
    errLoadTitle: "Couldn't load screenings", errLoadBody: "The service returned an error ({code}). Please try again.",
    errReachTitle: "Couldn't reach the service", errReachBody: "Check your connection and try again.",
    modalTitle: "New patient screening", fldPatientName: "Patient name or initials", fldDob: "Date of birth",
    cancel: "Cancel", createLink: "Create link",
    secureLinkNote: "Secure link — send this to the patient. It opens the questionnaire (no login needed).",
    copy: "Copy", done: "Done",
    backAll: "All patients", detRiskEstimate: "Risk estimate", detPostInd: "post-screening, this individual", gaugeCap: "likelihood",
    detRecall: "Word recall", detRecallHint: "delayed memory", detMood: "Mood", detAge: "Age band", detAgeHint: "prior anchor",
    detRecommend: "Recommended next step", detDecisionSupport: "Decision support for the clinician — not a diagnosis or an automated verdict.",
    detHowTitle: "How the estimate was reached", detHowSub: "A transparent, deterministic breakdown — every input and how it moved the estimate.",
    detBaseline: "Age-group baseline", detRiskFactors: "Risk factors", detPreEst: "Pre-screening estimate", detSignals: "Screening signals", detPostEst: "Post-screening estimate",
    detBorn: "Born", detScreened: "Screened",
    detPlaceholder: "Placeholder model pending calibration and clinical sign-off. Decision support for a clinician; not a diagnosis.",
    printPdf: "Print / Save PDF", langLabel: "Language",
  },
  es: {
    signinSub: "Espacio del clínico · evaluación cognitiva",
    fldEmail: "Correo electrónico", fldPassword: "Contraseña", signIn: "Iniciar sesión",
    forgot: "¿Olvidó su contraseña?", forgotLead: "Introduzca su correo y le enviaremos un enlace para restablecerla.",
    sendReset: "Enviar enlace", backToSignin: "← Volver a iniciar sesión",
    resetSub: "Elija una nueva contraseña", newPassword: "Nueva contraseña", confirmPassword: "Confirmar contraseña", savePassword: "Guardar contraseña",
    noteSecure: "Acceso seguro para clínicos.", noteDev: "Prototipo — modo de desarrollo.",
    loginFailed: "No se pudo iniciar sesión.", resetSent: "Si ese correo tiene una cuenta, le enviaremos un enlace. Revise su bandeja de entrada.",
    resetSendErr: "No se pudo enviar el correo de restablecimiento.", pwShort: "Use al menos 8 caracteres.",
    pwMismatch: "Las contraseñas no coinciden.", pwUpdated: "Contraseña actualizada. Redirigiendo al inicio de sesión…", pwUpdateErr: "No se pudo actualizar la contraseña.",
    workspace: "Espacio de trabajo", navDashboard: "Panel", roleCareTeam: "Equipo médico",
    dashTitle: "Evaluaciones de pacientes",
    dashSub: "Envíe al paciente un enlace seguro antes de su visita. Las evaluaciones completadas aparecen aquí con un análisis.",
    exportCsv: "Exportar CSV", newScreening: "Nueva evaluación", searchPh: "Buscar pacientes",
    thPatient: "Paciente", thDate: "Fecha", thStatus: "Estado", thRisk: "Riesgo", thAction: "Acción",
    statTotal: "Pacientes totales", statCompleted: "Completadas", statAwaiting: "Pendientes", statElevated: "Riesgo elevado",
    chipCompleted: "Completada", chipAwaiting: "Pendiente",
    bandLow: "Riesgo bajo", bandSome: "Algunos factores de riesgo", bandElev: "Riesgo elevado",
    actRoutine: "Seguimiento de rutina", actPrimary: "Seguimiento en atención primaria", actPrompt: "Evaluación clínica pronta", actAwaiting: "Pendiente de completar",
    btnView: "Ver", btnCopyLink: "Copiar enlace", btnCopied: "Copiado", btnCopy: "Copiar",
    emptyNoneTitle: "Aún no hay evaluaciones",
    emptyNoneBody: "Haga clic en <strong>Nueva evaluación</strong> para registrar a un paciente y generar su enlace seguro al cuestionario.",
    emptyNoMatchTitle: "Sin resultados", emptyNoMatchBody: "Ningún paciente coincide con “{q}”.",
    errLoadTitle: "No se pudieron cargar las evaluaciones", errLoadBody: "El servicio devolvió un error ({code}). Inténtelo de nuevo.",
    errReachTitle: "No se pudo conectar con el servicio", errReachBody: "Compruebe su conexión e inténtelo de nuevo.",
    modalTitle: "Nueva evaluación de paciente", fldPatientName: "Nombre o iniciales del paciente", fldDob: "Fecha de nacimiento",
    cancel: "Cancelar", createLink: "Crear enlace",
    secureLinkNote: "Enlace seguro — envíelo al paciente. Abre el cuestionario (no requiere inicio de sesión).",
    copy: "Copiar", done: "Listo",
    backAll: "Todos los pacientes", detRiskEstimate: "Estimación de riesgo", detPostInd: "tras la evaluación, esta persona", gaugeCap: "probabilidad",
    detRecall: "Recuerdo de palabras", detRecallHint: "memoria diferida", detMood: "Estado de ánimo", detAge: "Grupo de edad", detAgeHint: "ancla previa",
    detRecommend: "Próximo paso recomendado", detDecisionSupport: "Apoyo a la decisión del clínico, no un diagnóstico ni un veredicto automático.",
    detHowTitle: "Cómo se obtuvo la estimación", detHowSub: "Un desglose transparente y determinista: cada dato y cómo modificó la estimación.",
    detBaseline: "Base por grupo de edad", detRiskFactors: "Factores de riesgo", detPreEst: "Estimación previa", detSignals: "Señales de la evaluación", detPostEst: "Estimación posterior",
    detBorn: "Nacido", detScreened: "Evaluado",
    detPlaceholder: "Modelo provisional pendiente de calibración y aprobación clínica. Apoyo a la decisión del clínico; no es un diagnóstico.",
    printPdf: "Imprimir / Guardar PDF", langLabel: "Idioma",
  },
  fr: {
    signinSub: "Espace clinicien · dépistage cognitif",
    fldEmail: "E-mail", fldPassword: "Mot de passe", signIn: "Se connecter",
    forgot: "Mot de passe oublié ?", forgotLead: "Saisissez votre e-mail et nous vous enverrons un lien de réinitialisation.",
    sendReset: "Envoyer le lien", backToSignin: "← Retour à la connexion",
    resetSub: "Choisissez un nouveau mot de passe", newPassword: "Nouveau mot de passe", confirmPassword: "Confirmer le mot de passe", savePassword: "Enregistrer",
    noteSecure: "Accès clinicien sécurisé.", noteDev: "Prototype — mode développement.",
    loginFailed: "Échec de la connexion.", resetSent: "Si cet e-mail a un compte, un lien arrive. Vérifiez votre boîte de réception.",
    resetSendErr: "Impossible d'envoyer l'e-mail de réinitialisation.", pwShort: "Utilisez au moins 8 caractères.",
    pwMismatch: "Les mots de passe ne correspondent pas.", pwUpdated: "Mot de passe mis à jour. Redirection vers la connexion…", pwUpdateErr: "Impossible de mettre à jour le mot de passe.",
    workspace: "Espace de travail", navDashboard: "Tableau de bord", roleCareTeam: "Équipe soignante",
    dashTitle: "Dépistages des patients",
    dashSub: "Envoyez au patient un lien sécurisé avant sa visite. Les dépistages terminés apparaissent ici avec une analyse.",
    exportCsv: "Exporter CSV", newScreening: "Nouveau dépistage", searchPh: "Rechercher des patients",
    thPatient: "Patient", thDate: "Date", thStatus: "Statut", thRisk: "Risque", thAction: "Action",
    statTotal: "Patients au total", statCompleted: "Terminés", statAwaiting: "En attente", statElevated: "Risque élevé",
    chipCompleted: "Terminé", chipAwaiting: "En attente",
    bandLow: "Risque faible", bandSome: "Quelques facteurs de risque", bandElev: "Risque élevé",
    actRoutine: "Suivi de routine", actPrimary: "Suivi en médecine générale", actPrompt: "Évaluation clinique rapide", actAwaiting: "En attente d'achèvement",
    btnView: "Voir", btnCopyLink: "Copier le lien", btnCopied: "Copié", btnCopy: "Copier",
    emptyNoneTitle: "Aucun dépistage pour l'instant",
    emptyNoneBody: "Cliquez sur <strong>Nouveau dépistage</strong> pour enregistrer un patient et générer son lien sécurisé vers le questionnaire.",
    emptyNoMatchTitle: "Aucun résultat", emptyNoMatchBody: "Aucun patient ne correspond à « {q} ».",
    errLoadTitle: "Impossible de charger les dépistages", errLoadBody: "Le service a renvoyé une erreur ({code}). Veuillez réessayer.",
    errReachTitle: "Impossible de joindre le service", errReachBody: "Vérifiez votre connexion et réessayez.",
    modalTitle: "Nouveau dépistage de patient", fldPatientName: "Nom ou initiales du patient", fldDob: "Date de naissance",
    cancel: "Annuler", createLink: "Créer le lien",
    secureLinkNote: "Lien sécurisé — envoyez-le au patient. Il ouvre le questionnaire (sans connexion).",
    copy: "Copier", done: "Terminé",
    backAll: "Tous les patients", detRiskEstimate: "Estimation du risque", detPostInd: "après dépistage, cette personne", gaugeCap: "probabilité",
    detRecall: "Rappel de mots", detRecallHint: "mémoire différée", detMood: "Humeur", detAge: "Tranche d'âge", detAgeHint: "ancrage initial",
    detRecommend: "Prochaine étape recommandée", detDecisionSupport: "Aide à la décision du clinicien — ni un diagnostic ni un verdict automatique.",
    detHowTitle: "Comment l'estimation a été obtenue", detHowSub: "Une décomposition transparente et déterministe : chaque donnée et son effet sur l'estimation.",
    detBaseline: "Base par tranche d'âge", detRiskFactors: "Facteurs de risque", detPreEst: "Estimation pré-dépistage", detSignals: "Signaux du dépistage", detPostEst: "Estimation post-dépistage",
    detBorn: "Né(e) le", detScreened: "Dépisté le",
    detPlaceholder: "Modèle provisoire en attente de calibrage et de validation clinique. Aide à la décision du clinicien ; pas un diagnostic.",
    printPdf: "Imprimer / Enregistrer en PDF", langLabel: "Langue",
  },
  de: {
    signinSub: "Arbeitsbereich für Behandelnde · kognitives Screening",
    fldEmail: "E-Mail", fldPassword: "Passwort", signIn: "Anmelden",
    forgot: "Passwort vergessen?", forgotLead: "Geben Sie Ihre E-Mail ein, und wir senden einen Link zum Zurücksetzen.",
    sendReset: "Link senden", backToSignin: "← Zurück zur Anmeldung",
    resetSub: "Neues Passwort wählen", newPassword: "Neues Passwort", confirmPassword: "Passwort bestätigen", savePassword: "Passwort speichern",
    noteSecure: "Sicherer Zugang für Behandelnde.", noteDev: "Prototyp — Entwicklungsmodus.",
    loginFailed: "Anmeldung fehlgeschlagen.", resetSent: "Falls zu dieser E-Mail ein Konto besteht, ist ein Link unterwegs. Prüfen Sie Ihren Posteingang.",
    resetSendErr: "Die Zurücksetzen-E-Mail konnte nicht gesendet werden.", pwShort: "Verwenden Sie mindestens 8 Zeichen.",
    pwMismatch: "Die Passwörter stimmen nicht überein.", pwUpdated: "Passwort aktualisiert. Weiter zur Anmeldung…", pwUpdateErr: "Das Passwort konnte nicht aktualisiert werden.",
    workspace: "Arbeitsbereich", navDashboard: "Dashboard", roleCareTeam: "Behandlungsteam",
    dashTitle: "Patienten-Screenings",
    dashSub: "Senden Sie dem Patienten vor dem Termin einen sicheren Link. Abgeschlossene Screenings erscheinen hier mit einer Auswertung.",
    exportCsv: "CSV exportieren", newScreening: "Neues Screening", searchPh: "Patienten suchen",
    thPatient: "Patient", thDate: "Datum", thStatus: "Status", thRisk: "Risiko", thAction: "Aktion",
    statTotal: "Patienten gesamt", statCompleted: "Abgeschlossen", statAwaiting: "Ausstehend", statElevated: "Erhöhtes Risiko",
    chipCompleted: "Abgeschlossen", chipAwaiting: "Ausstehend",
    bandLow: "Geringes Risiko", bandSome: "Einige Risikofaktoren", bandElev: "Erhöhtes Risiko",
    actRoutine: "Routinekontrolle", actPrimary: "Hausärztliche Abklärung", actPrompt: "Zeitnahe klinische Abklärung", actAwaiting: "Abschluss ausstehend",
    btnView: "Ansehen", btnCopyLink: "Link kopieren", btnCopied: "Kopiert", btnCopy: "Kopieren",
    emptyNoneTitle: "Noch keine Screenings",
    emptyNoneBody: "Klicken Sie auf <strong>Neues Screening</strong>, um einen Patienten anzulegen und seinen sicheren Fragebogen-Link zu erzeugen.",
    emptyNoMatchTitle: "Keine Treffer", emptyNoMatchBody: "Kein Patient passt zu „{q}“.",
    errLoadTitle: "Screenings konnten nicht geladen werden", errLoadBody: "Der Dienst hat einen Fehler gemeldet ({code}). Bitte erneut versuchen.",
    errReachTitle: "Dienst nicht erreichbar", errReachBody: "Prüfen Sie Ihre Verbindung und versuchen Sie es erneut.",
    modalTitle: "Neues Patienten-Screening", fldPatientName: "Name oder Initialen des Patienten", fldDob: "Geburtsdatum",
    cancel: "Abbrechen", createLink: "Link erstellen",
    secureLinkNote: "Sicherer Link — senden Sie ihn dem Patienten. Er öffnet den Fragebogen (keine Anmeldung nötig).",
    copy: "Kopieren", done: "Fertig",
    backAll: "Alle Patienten", detRiskEstimate: "Risikoschätzung", detPostInd: "nach dem Screening, diese Person", gaugeCap: "Wahrscheinlichkeit",
    detRecall: "Wortabruf", detRecallHint: "verzögertes Gedächtnis", detMood: "Stimmung", detAge: "Altersgruppe", detAgeHint: "Ausgangsanker",
    detRecommend: "Empfohlener nächster Schritt", detDecisionSupport: "Entscheidungshilfe für die Behandelnden — keine Diagnose und kein automatisches Urteil.",
    detHowTitle: "Wie die Schätzung zustande kam", detHowSub: "Eine transparente, deterministische Aufschlüsselung — jede Eingabe und ihr Effekt auf die Schätzung.",
    detBaseline: "Ausgangswert der Altersgruppe", detRiskFactors: "Risikofaktoren", detPreEst: "Schätzung vor dem Screening", detSignals: "Screening-Signale", detPostEst: "Schätzung nach dem Screening",
    detBorn: "Geboren", detScreened: "Gescreent",
    detPlaceholder: "Vorläufiges Modell, ausstehende Kalibrierung und klinische Freigabe. Entscheidungshilfe für Behandelnde; keine Diagnose.",
    printPdf: "Drucken / als PDF speichern", langLabel: "Sprache",
  },
};

let lang = localStorage.getItem("dp_lang");
if (!lang || !STR[lang]) lang = (navigator.language || "en").slice(0, 2);
if (!STR[lang]) lang = "en";

export function getLang() {
  return lang;
}
export function setLang(l) {
  if (STR[l]) {
    lang = l;
    localStorage.setItem("dp_lang", l);
  }
}
export function t(key, vars) {
  let s = (STR[lang] && STR[lang][key]) ?? STR.en[key] ?? key;
  if (vars) for (const k in vars) s = s.replaceAll(`{${k}}`, vars[k]);
  return s;
}
// Apply to static HTML: [data-i18n] sets textContent, [data-i18n-ph] sets the placeholder.
export function applyStatic(root = document) {
  root.querySelectorAll("[data-i18n]").forEach((el) => { el.textContent = t(el.getAttribute("data-i18n")); });
  root.querySelectorAll("[data-i18n-ph]").forEach((el) => { el.setAttribute("placeholder", t(el.getAttribute("data-i18n-ph"))); });
}
