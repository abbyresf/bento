import { useState } from 'react';
import { UNIVERSITIES } from '../../data/universities';
import './UniversityPicker.css';

/* Lowercase, accents and dashes flattened, so "rutgers new" finds "Rutgers University–New Brunswick". */
const norm = (t) => t.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

/* A school matches when every word typed starts a word in its name, short name, a nickname or its city. Matching
 * from the start of words, not anywhere inside them: "bos" used to find Tufts through "jumbos" and miss Emerson,
 * which is in Boston (13 Dec 2026). */
function matchesSchool(uni, query) {
  const typed = norm(query).split(' ').filter(Boolean);
  if (!typed.length) return true;
  const words = norm([uni.name, uni.abbreviation, uni.location, ...(uni.aliases ?? [])].join(' ')).split(' ');
  return typed.every((t) => words.some((w) => w.startsWith(t)));
}

/* The short name adds something only when it differs from how the name starts: "BU" and "MIT" yes, "Brandeis" under
 * Brandeis University no. */
const showsAbbr = (uni) => uni.abbreviation && !norm(uni.name).startsWith(norm(uni.abbreviation));

/* Open schools first, A to Z. Schools still coming go last, A to Z, under their own label. */
const byName = (a, b) => a.name.localeCompare(b.name);

export default function UniversityPicker({ value, onChange, onRequestSchool, searchOnly = false }) {
  const [query, setQuery] = useState('');

  const q = query.trim();
  const selectedUni = UNIVERSITIES.find((u) => u.id === value);
  const showingSearch = !searchOnly || !!q;
  const matches = showingSearch ? UNIVERSITIES.filter((u) => matchesSchool(u, q)) : [];
  const open = matches.filter((u) => u.available).sort(byName);
  const soon = matches.filter((u) => !u.available).sort(byName);
  const filtered = [...open, ...soon];

  const handleSelect = (id) => {
    onChange(id);
    if (searchOnly) setQuery('');
  };

  return (
    <div className="university-picker">
      <div className="university-search-wrap">
        <svg className="search-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <circle cx="11" cy="11" r="8"></circle>
          <line x1="21" y1="21" x2="16.65" y2="16.65"></line>
        </svg>
        <input
          type="text"
          className="university-search"
          placeholder={searchOnly && selectedUni ? `Change university…` : 'Search by school or city'}
          aria-label="Search schools"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        {query && (
          <button className="search-clear" type="button" onClick={() => setQuery('')} aria-label="Clear search">
            ×
          </button>
        )}
      </div>

      {searchOnly && !q && selectedUni && (
        <div className="university-current">
          <div className="university-info">
            <div className="university-name-row">
              <span className="university-name">{selectedUni.name}</span>
              <span className="university-abbr">{selectedUni.abbreviation}</span>
            </div>
            <span className="university-location">{selectedUni.location}</span>
          </div>
          <svg className="check-icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
            <polyline points="20 6 9 17 4 12"></polyline>
          </svg>
        </div>
      )}

      <div className="university-list">
        {showingSearch && filtered.length === 0 && q && (
          <p className="university-empty">No universities found for "{query}"</p>
        )}
        {[open, soon].map((group, gi) => group.length > 0 && (
          <div key={gi} className="university-group" role="group" aria-label={gi ? 'Coming soon' : 'Open now'}>
            {gi === 1 && <p className="university-group-label">Coming soon</p>}
            {group.map((uni) => (
              <button
                key={uni.id}
                type="button"
                className={`university-option ${value === uni.id ? 'selected' : ''} ${!uni.available ? 'coming-soon' : ''}`}
                onClick={() => uni.available && handleSelect(uni.id)}
                disabled={!uni.available}
                aria-pressed={uni.available ? value === uni.id : undefined}
                aria-label={`${uni.name}, ${uni.location}${uni.available ? '' : ', coming soon'}`}
              >
                <span className="university-info">
                  <span className="university-name">{uni.name}</span>
                  <span className="university-location">
                    {uni.location}
                    {showsAbbr(uni) && <span className="university-abbr"> · {uni.abbreviation}</span>}
                  </span>
                </span>
                {uni.available && value === uni.id && (
                  <svg className="check-icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden="true">
                    <polyline points="20 6 9 17 4 12"></polyline>
                  </svg>
                )}
              </button>
            ))}
          </div>
        ))}
      </div>

      {onRequestSchool && (
        <p className="university-request-prompt">
          Is your school not listed?{' '}
          <button
            type="button"
            className="university-request-link"
            onClick={onRequestSchool}
          >
            Fill out a request!
          </button>
        </p>
      )}
    </div>
  );
}
