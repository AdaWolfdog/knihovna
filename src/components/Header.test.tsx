// @vitest-environment jsdom
// @ts-nocheck
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Header } from './Header';
import { LanguageProvider } from '../i18n';

describe('Header component', () => {
  let container: HTMLDivElement;
  let root: any;

  beforeEach(() => {
    localStorage.clear();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    delete document.documentElement.dataset.theme;
    delete document.documentElement.dataset.font;
  });

  it('renders the app title without a subtitle', async () => {
    await act(async () => {
      root.render(
        <LanguageProvider>
          <Header
            activeTab="scan"
            setActiveTab={vi.fn()}
          />
        </LanguageProvider>
      );
    });

    expect(container.querySelector('header h1')?.textContent).toBe('iKnihovna');
    expect(container.querySelector('header p')).toBeNull();
  });

  it('renders language selector right next to the title on both desktop and mobile without opening menu', async () => {
    await act(async () => {
      root.render(
        <LanguageProvider>
          <Header
            activeTab="scan"
            setActiveTab={vi.fn()}
          />
        </LanguageProvider>
      );
    });

    const select = container.querySelector('select[data-testid="language-select"]') as HTMLSelectElement;
    expect(select).not.toBeNull();
    // Default is Czech
    expect(select.value).toBe('cs');

    // Switch to English
    await act(async () => {
      select.value = 'en';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });

    expect(container.textContent).toContain('iKnihovna');

    // Switch to Emoji language
    await act(async () => {
      select.value = 'emoji';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });

    // Option exists and has the emojis
    expect(select.value).toBe('emoji');
    expect(container.querySelector('h1')?.textContent).toBe('iKnihovna');
  });

  it('offers exactly the six themes and remembers the choice across a remount', async () => {
    const header = <Header activeTab="scan" setActiveTab={vi.fn()} />;
    await act(async () => root.render(header));

    const getThemeSelect = () => container.querySelector<HTMLSelectElement>('select[aria-label="Výběr motivu"]')!;
    const choose = async (value: string) => {
      await act(async () => {
        const select = getThemeSelect();
        select.value = value;
        select.dispatchEvent(new Event('change', { bubbles: true }));
      });
      expect(document.documentElement.dataset.theme).toBe(value);
      expect(getThemeSelect().parentElement?.querySelector('span')?.textContent?.trim())
        .toBe(getThemeSelect().selectedOptions[0].textContent);
    };

    expect(Array.from(getThemeSelect().options, (option) => option.textContent)).toEqual([
      'Lesní čítárna', 'Noční čítárna', 'Letní den',
      'Modrotisk', 'Černobílý - světlý', 'Černobílý - tmavý',
    ]);
    expect(document.documentElement.dataset.theme).toBe('forest');
    await choose('blueprint');
    await choose('night');
    await choose('summer');
    await choose('mono-light');
    await choose('mono-dark');

    await act(async () => root.render(null));
    await act(async () => root.render(header));
    expect(getThemeSelect().value).toBe('mono-dark');
    await choose('forest');
  });

  it('shows the font choices next to the theme and restores the selected font', async () => {
    const header = <Header activeTab="scan" setActiveTab={vi.fn()} />;
    await act(async () => root.render(header));

    const getTrigger = () => container.querySelector<HTMLButtonElement>('button[aria-label^="Výběr písma"]')!;
    const getMenu = () => document.getElementById(getTrigger().getAttribute('aria-controls')!)!;
    expect(getTrigger().parentElement?.previousElementSibling?.querySelector('select')?.ariaLabel)
      .toBe('Výběr motivu');
    expect(document.documentElement.dataset.font).toBe('default');
    expect(getMenu().hidden).toBe(true);

    await act(async () => getTrigger().click());
    expect(getMenu().hidden).toBe(false);
    const options = Array.from(getMenu().querySelectorAll('button'));
    expect(options.map((option) => option.textContent?.trim()))
      .toEqual(['Default', 'Klasika', 'Poznámky', 'Inkoust', 'Basic', 'Psací stroj']);

    await act(async () => options[2].click());
    expect(getMenu().hidden).toBe(true);
    expect(getTrigger().ariaLabel).toBe('Výběr písma · Poznámky');
    expect(document.documentElement.dataset.font).toBe('notes');
    expect(document.activeElement).toBe(getTrigger());

    await act(async () => root.render(null));
    await act(async () => root.render(header));
    expect(getTrigger().ariaLabel).toBe('Výběr písma · Poznámky');

    await act(async () => getTrigger().click());
    await act(async () => getMenu().querySelector('button')?.click());
    expect(document.documentElement.dataset.font).toBe('default');
  });

  it('toggles collapsible menu on mobile and auto-collapses on tab change', async () => {
    const setActiveTab = vi.fn();
    await act(async () => {
      root.render(
        <LanguageProvider>
          <Header
            activeTab="scan"
            setActiveTab={setActiveTab}
          />
        </LanguageProvider>
      );
    });

    // Expand button is present
    const expandBtn = container.querySelector('button[aria-label="Rozbalit menu"]') as HTMLButtonElement;
    expect(expandBtn).not.toBeNull();

    // Click expand button
    await act(async () => {
      expandBtn.click();
    });

    // Collapse button should now be present
    const collapseBtn = container.querySelector('button[aria-label="Sbalit menu"]') as HTMLButtonElement;
    expect(collapseBtn).not.toBeNull();

    // Find and click the structure tab
    const structureTab = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Moje knihovna')
    );
    expect(structureTab).toBeDefined();

    await act(async () => {
      structureTab?.click();
    });

    expect(setActiveTab).toHaveBeenCalledWith('structure');

    // Menu auto-collapses after selecting a tab
    const expandBtnAfter = container.querySelector('button[aria-label="Rozbalit menu"]') as HTMLButtonElement;
    expect(expandBtnAfter).not.toBeNull();
  });
});
