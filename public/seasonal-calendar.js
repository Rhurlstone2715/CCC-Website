// Campaign boundaries are midnight in Cayman (UTC-5), independent of visitor timezone.
window.cccSeasonalGreeting = (now = Date.now()) => {
  if (now >= Date.parse('2026-12-31T00:00:00-05:00') && now < Date.parse('2027-01-08T00:00:00-05:00')) return 'newyear';
  if (now >= Date.parse('2026-12-01T00:00:00-05:00') && now < Date.parse('2026-12-31T00:00:00-05:00')) return 'christmas';
  return null;
};
