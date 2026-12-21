import { readFileSync } from 'node:fs'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import * as SpellCopyStrategies from '@/spellcasting/SpellCopyStrategies'
import * as SpellListResolverModule from '@/spellcasting/SpellListResolver'
import { CREATURE_SIZE_FIELD } from '@/systems/creatureSizes'
import { globalLog } from '@/utils'
import CreatureBuilderFormUI from './CreatureBuilderFormUI'
import {
    CasterType,
    DefaultCreatureLevel,
    MagicalTradition,
    Options,
    Skills,
    Statistics,
} from './Keys'
import { statisticValues } from './Values'
import { GENERATE_ATTACKS_FROM_WEAPONS } from './WeaponAttackGenerator'

vi.mock('@/utils', () => ({ globalLog: vi.fn() }))

let CreatureBuilderForm: typeof import('./CreatureBuilderForm').CreatureBuilderForm
let Actor: { create: ReturnType<typeof vi.fn> }
let Item: { create: ReturnType<typeof vi.fn> }

const mergeObject = (
    target: Record<string, unknown>,
    source: Record<string, unknown>,
) => ({
    ...target,
    ...source,
})

const getProperty = (obj: Record<string, any>, path: string) => {
    if (!obj || !path) return undefined
    return path.split('.').reduce((acc: any, part: string) => {
        if (acc && Object.keys(acc).includes(part)) {
            return acc[part]
        }
        return undefined
    }, obj)
}

const flattenObject = (
    obj: Record<string, unknown>,
    prefix = '',
): Record<string, unknown> => {
    const result: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(obj)) {
        const path = prefix ? `${prefix}.${key}` : key
        if (value && typeof value === 'object' && !Array.isArray(value)) {
            Object.assign(
                result,
                flattenObject(value as Record<string, unknown>, path),
            )
        } else {
            result[path] = value
        }
    }
    return result
}

const buildActor = (overrides: Record<string, unknown> = {}) => ({
    name: 'Base Actor',
    system: {},
    items: [],
    update: vi.fn().mockResolvedValue(undefined),
    updateEmbeddedDocuments: vi.fn().mockResolvedValue(undefined),
    deleteEmbeddedDocuments: vi.fn().mockResolvedValue(undefined),
    sheet: { render: vi.fn() },
    ...overrides,
})

beforeAll(async () => {
    class MockApplicationV2 {
        static DEFAULT_OPTIONS = {}
        static PARTS = {}
        options: any = {}
        element: unknown

        constructor(options?: any) {
            this.options = this._initializeApplicationOptions(options ?? {})
        }

        _initializeApplicationOptions(options: any) {
            const defaults = (this.constructor as any).DEFAULT_OPTIONS ?? {}
            return { ...defaults, ...options }
        }

        _configureRenderParts() {
            return {
                ...((this.constructor as any).PARTS ?? {}),
            }
        }

        async _prepareContext() {
            return {}
        }

        async _preRender() {}

        async _onRender() {}

        get id() {
            return this.options.id
        }

        close() {
            return Promise.resolve(this)
        }
    }

    const HandlebarsApplicationMixin = (Base: any) =>
        class extends Base {
            static PARTS = {}
        }

    vi.stubGlobal('foundry', {
        applications: {
            api: {
                ApplicationV2: MockApplicationV2,
                HandlebarsApplicationMixin,
            },
            ux: {
                DragDrop: class MockDragDrop {
                    static instances: MockDragDrop[] = []
                    config: any
                    boundTo: unknown

                    constructor(config: any) {
                        this.config = config
                        MockDragDrop.instances.push(this)
                    }

                    bind(element: unknown) {
                        this.boundTo = element
                        return this
                    }
                },
            },
        },
        utils: {
            mergeObject,
            getProperty,
            flattenObject,
        },
    })
    vi.stubGlobal('game', {
        i18n: { localize: (key: string) => `loc:${key}` },
        modules: new Map(),
    })
    vi.stubGlobal('Handlebars', { registerHelper: vi.fn() })

    Actor = { create: vi.fn() }
    Item = { create: vi.fn() }
    vi.stubGlobal('Actor', Actor)
    vi.stubGlobal('Item', Item)

    const module = await import('./CreatureBuilderForm')
    CreatureBuilderForm = module.CreatureBuilderForm
})

beforeEach(() => {
    vi.clearAllMocks()
})

describe('CreatureBuilderForm', () => {
    it('uses form name when provided', () => {
        const form = new CreatureBuilderForm(buildActor({ name: 'Fallback' }))
        const result = form.applyName({ [Statistics.name]: 'Custom Name' })
        expect(result).toEqual({
            name: 'Custom Name',
            'prototypeToken.name': 'Custom Name',
        })
    })

    it('falls back to actor name when name is missing', () => {
        const form = new CreatureBuilderForm(buildActor({ name: 'Fallback' }))
        const result = form.applyName({})
        expect(result).toEqual({
            name: 'Fallback',
            'prototypeToken.name': 'Fallback',
        })
    })

    it('writes the portrait and token image paths', () => {
        const form = new CreatureBuilderForm(buildActor())
        expect(
            form.applyImages({
                img: 'actors/portrait.webp',
                'prototypeToken.texture.src': 'actors/token.webp',
            }),
        ).toEqual({
            img: 'actors/portrait.webp',
            'prototypeToken.texture.src': 'actors/token.webp',
        })
    })

    it('replaces a blank image with the default artwork', () => {
        const form = new CreatureBuilderForm(buildActor())
        expect(
            form.applyImages({
                img: '   ',
                'prototypeToken.texture.src': '',
            }),
        ).toEqual({
            img: 'icons/svg/mystery-man.svg',
            'prototypeToken.texture.src': 'icons/svg/mystery-man.svg',
        })
        expect(form.applyImages({})).toEqual({
            img: 'icons/svg/mystery-man.svg',
            'prototypeToken.texture.src': 'icons/svg/mystery-man.svg',
        })
    })

    it('uses the system default artwork when a removed image is saved', () => {
        const implementation = {
            getDefaultArtwork: vi.fn(() => ({
                img: 'systems/pf2e/icons/default-icons/npc.svg',
                texture: { src: 'systems/pf2e/icons/default-icons/npc.svg' },
            })),
        }
        ;(Actor as { implementation?: unknown }).implementation = implementation
        try {
            const actor = buildActor({
                type: 'npc',
                toObject: () => ({ type: 'npc', name: 'Goblin' }),
            })
            const form = new CreatureBuilderForm(actor)
            expect(form.applyImages({ img: '' })).toEqual({
                img: 'systems/pf2e/icons/default-icons/npc.svg',
                'prototypeToken.texture.src':
                    'systems/pf2e/icons/default-icons/npc.svg',
            })
            expect(implementation.getDefaultArtwork).toHaveBeenCalledWith({
                type: 'npc',
                name: 'Goblin',
            })
        } finally {
            delete (Actor as { implementation?: unknown }).implementation
        }
    })

    it('uses mystery-man when the system artwork omits an image', () => {
        ;(Actor as { implementation?: unknown }).implementation = {
            getDefaultArtwork: () => undefined,
        }
        try {
            const form = new CreatureBuilderForm(buildActor({ type: 'npc' }))
            expect(form.applyImages({})).toEqual({
                img: 'icons/svg/mystery-man.svg',
                'prototypeToken.texture.src': 'icons/svg/mystery-man.svg',
            })
        } finally {
            delete (Actor as { implementation?: unknown }).implementation
        }
    })

    it('falls back when default artwork cannot be read', () => {
        ;(Actor as { implementation?: unknown }).implementation = {
            getDefaultArtwork: () => {
                throw new Error('unavailable')
            },
        }
        try {
            const form = new CreatureBuilderForm(buildActor())
            expect(form.applyImages({ img: '' }).img).toBe(
                'icons/svg/mystery-man.svg',
            )
            expect(globalLog).toHaveBeenCalledWith(
                true,
                'Failed to read default creature artwork',
                expect.any(Error),
            )
        } finally {
            delete (Actor as { implementation?: unknown }).implementation
        }
    })

    it('exposes the creature portrait and token image', () => {
        const form = new CreatureBuilderForm(
            buildActor({
                img: 'actors/portrait.webp',
                prototypeToken: { texture: { src: 'actors/token.webp' } },
            }),
        )
        const data = form.getData()
        expect(data.img).toBe('actors/portrait.webp')
        expect(data.tokenImg).toBe('actors/token.webp')
        expect(data.defaultImg).toBe('icons/svg/mystery-man.svg')
        expect(data.defaultTokenImg).toBe('icons/svg/mystery-man.svg')
    })

    it('uses the portrait when the token image is missing', () => {
        const form = new CreatureBuilderForm(
            buildActor({ img: 'actors/portrait.webp' }),
        )
        expect(form.getData().img).toBe('actors/portrait.webp')
        expect(form.getData().tokenImg).toBe('actors/portrait.webp')
    })

    it('uses default artwork when the creature has no images', () => {
        const form = new CreatureBuilderForm(buildActor())
        const data = form.getData()
        expect(data.img).toBe('icons/svg/mystery-man.svg')
        expect(data.tokenImg).toBe('icons/svg/mystery-man.svg')
    })

    it('writes a creature size onto the actor', () => {
        const form = new CreatureBuilderForm(buildActor())
        expect(form.applySize({ [CREATURE_SIZE_FIELD]: 'large' })).toEqual({
            'system.traits.size.value': 'lg',
        })
        expect(form.applySize({ [CREATURE_SIZE_FIELD]: '  HUGE  ' })).toEqual({
            'system.traits.size.value': 'huge',
        })
    })

    it('ignores a size the active system does not publish', () => {
        const form = new CreatureBuilderForm(buildActor())
        expect(form.applySize({ [CREATURE_SIZE_FIELD]: 'colossal' })).toEqual(
            {},
        )
        expect(form.applySize({ [CREATURE_SIZE_FIELD]: '   ' })).toEqual({})
        expect(form.applySize({ [CREATURE_SIZE_FIELD]: 2 })).toEqual({})
        expect(form.applySize({})).toEqual({})
    })

    it('accepts a size only the active system publishes', () => {
        const holder = globalThis as { CONFIG?: unknown }
        const previous = holder.CONFIG
        holder.CONFIG = {
            PF2E: {
                actorSizes: {
                    tiny: 'Tiny',
                    med: 'Medium',
                    colossal: 'Colossal',
                },
            },
        }
        try {
            const form = new CreatureBuilderForm(buildActor())
            expect(
                form.applySize({ [CREATURE_SIZE_FIELD]: 'colossal' }),
            ).toEqual({ 'system.traits.size.value': 'colossal' })
            expect(form.applySize({ [CREATURE_SIZE_FIELD]: 'large' })).toEqual(
                {},
            )
        } finally {
            holder.CONFIG = previous
        }
    })

    it('normalizes traits input', () => {
        const form = new CreatureBuilderForm(buildActor())
        const result = form.applyTraits({
            'PF2EMONSTERMAKER.traits': '  Evil,  UNDEAD , ,  ',
        })
        expect(result).toEqual({
            'system.traits.value': ['evil', 'undead'],
        })
    })

    it('returns empty traits when input is blank', () => {
        const form = new CreatureBuilderForm(buildActor())
        const result = form.applyTraits({
            'PF2EMONSTERMAKER.traits': '   ',
        })
        expect(result).toEqual({})
    })

    it('applies level as a number', () => {
        const form = new CreatureBuilderForm(buildActor())
        form.level = '5'
        expect(form.applyLevel()).toEqual({
            'system.details.level.value': 5,
            'system.details.level.base': 5,
        })
    })

    it('applies hit points based on level option', () => {
        const form = new CreatureBuilderForm(buildActor())
        form.level = '1'
        const result = form.applyHitPoints({
            [Statistics.hp]: Options.moderate,
        })
        const expected = parseInt(
            statisticValues[Statistics.hp]['1'][Options.moderate],
            10,
        )
        expect(result).toEqual({ 'system.attributes.hp.value': expected })
    })

    it('creates every added attack and continues when one fails', async () => {
        const form = new CreatureBuilderForm(buildActor())
        form.level = '1'
        Item.create.mockImplementation(async (data: { name?: string }) => {
            if (data.name === 'Bite') throw new Error('no')
            return data
        })

        try {
            await form.applyManualAttacks({
                attackName1: 'Claw',
                attackBonus1: Options.high,
                attackDamage1: Options.moderate,
                attackName0: 'Bite',
                attackBonus0: Options.low,
                attackDamage0: Options.moderate,
                attackName2: 'Bad',
                attackBonus2: 'nope',
                attackDamage2: Options.moderate,
                attackName3: '   ',
                attackBonus3: Options.extreme,
                attackDamage3: Options.low,
                attackName4: 'Ghost',
                attackBonus4: 4,
                attackDamage4: Options.low,
                attackSource4: '{"item":{"type":"melee","system":{}}}',
                attackName5: 'Shade',
                attackBonus5: Options.low,
                attackDamage5: 2,
                attackSource5: '{"item":{"type":"melee","system":{}}}',
                unrelated: 'skip',
            })

            expect(Item.create.mock.calls.map((call) => call[0].name)).toEqual([
                'Bite',
                'Claw',
                'loc:PF2EMONSTERMAKER.strike',
            ])
            expect(globalLog).toHaveBeenCalledWith(
                true,
                'Failed to add attack "Bite"',
                expect.any(Error),
            )
            expect(globalLog).toHaveBeenCalledWith(
                true,
                'Failed to add attack "Bad"',
            )
        } finally {
            Item.create.mockReset()
        }
    })

    it('keeps the original strike when the copied source cannot be read', async () => {
        const form = new CreatureBuilderForm(buildActor())
        form.level = '5'
        await form.applyManualAttacks({
            attackName0: 'Broken',
            attackBonus0: Options.high,
            attackDamage0: Options.high,
            attackSource0: '{',
            attackName1: 'Empty',
            attackBonus1: Options.low,
            attackDamage1: Options.low,
            attackSource1: '{}',
            attackName2: 'Tail',
            attackBonus2: Options.moderate,
            attackDamage2: Options.moderate,
            attackSource2: JSON.stringify({
                sourceLevel: '1',
                bonusTier: Options.moderate,
                damageTier: Options.moderate,
                bonus: null,
                item: {
                    type: 'melee',
                    system: [],
                },
            }),
            attackName3: 'Claw',
            attackBonus3: Options.high,
            attackDamage3: Options.high,
            attackSource3: JSON.stringify({
                sourceLevel: '1',
                bonusTier: Options.high,
                damageTier: Options.high,
                bonus: 9,
                item: {
                    type: 'melee',
                    system: {
                        bonus: 9,
                        damageRolls: {
                            bad: null,
                            note: { damage: 2, category: null },
                            splash: {
                                damage: '1',
                                damageType: 'fire',
                                category: 'splash',
                            },
                            claw: {
                                damage: '1d6+3',
                                damageType: 'slashing',
                                category: null,
                            },
                        },
                    },
                },
            }),
        })

        expect(Item.create.mock.calls.map((call) => call[0].name)).toEqual([
            'Broken',
            'Empty',
            'Tail',
            'Claw',
        ])
        expect(Item.create.mock.calls[0][0].system.damageRolls).toHaveProperty(
            'strikeDamageID',
        )
        expect(Item.create.mock.calls[2][0].system).toEqual({
            bonus: { value: 13 },
        })
        expect(
            Item.create.mock.calls[3][0].system.damageRolls.claw.damage,
        ).toBe('2d6+7')
        expect(
            Item.create.mock.calls[3][0].system.damageRolls.splash.damage,
        ).toBe('1')
    })

    it('creates a strike item with expected values', async () => {
        const form = new CreatureBuilderForm(buildActor())
        form.level = '1'
        await form.applyStrike({
            [Statistics.strikeBonus]: Options.high,
            [Statistics.strikeDamage]: Options.moderate,
        })

        const expectedBonus = parseInt(
            statisticValues[Statistics.strikeBonus]['1'][Options.high],
            10,
        )
        const expectedDamage =
            statisticValues[Statistics.strikeDamage]['1'][Options.moderate]

        expect(Item.create).toHaveBeenCalledTimes(1)
        const [payload, options] = Item.create.mock.calls[0]
        expect(payload).toMatchObject({
            name: 'loc:PF2EMONSTERMAKER.strike',
            type: 'melee',
            system: {
                damageRolls: {
                    strikeDamageID: {
                        damage: expectedDamage,
                        damageType: 'bludgeoning',
                    },
                },
                bonus: { value: expectedBonus },
            },
        })
        expect(options).toEqual({ parent: form.actor })
    })

    it('skips a strike when the chosen tiers have no table value', async () => {
        const form = new CreatureBuilderForm(buildActor())
        form.level = '1'
        expect(
            form.applyStrike({
                [Statistics.strikeBonus]: 'missing',
                [Statistics.strikeDamage]: Options.moderate,
            }),
        ).toBeUndefined()
        expect(Item.create).not.toHaveBeenCalled()

        // biome-ignore lint/complexity/useLiteralKeys: private method
        const blankType = form['manualStrikeItem'](
            'Strike',
            Options.high,
            Options.moderate,
            '  ',
        )
        expect(blankType?.system.damageRolls.strikeDamageID.damageType).toBe(
            'bludgeoning',
        )

        expect(
            // biome-ignore lint/complexity/useLiteralKeys: private method
            form['manualStrikeItem'](
                'Strike',
                Options.high,
                Options.moderate,
                'slashing',
                Number.NaN,
            ),
        ).toBeUndefined()
    })

    it('does not treat a fresh creature as having copied attacks', () => {
        const fresh = new CreatureBuilderForm(
            buildActor({ items: undefined }),
            { useDefaultLevel: true },
        )
        const copied = new CreatureBuilderForm(buildActor({ items: undefined }))
        // biome-ignore lint/complexity/useLiteralKeys: private method
        expect(fresh['hasCopiedAttacks']()).toBe(false)
        // biome-ignore lint/complexity/useLiteralKeys: private method
        expect(copied['hasCopiedAttacks']()).toBe(false)
    })

    it('skips spellcasting when option is none', async () => {
        const form = new CreatureBuilderForm(buildActor())
        form.level = '1'
        const result = await form.applySpellcasting({
            [Statistics.spellcasting]: Options.none,
        })
        expect(result).toBeUndefined()
        expect(Item.create).not.toHaveBeenCalled()
    })

    it('deletes existing spellcasting entries when option is none', async () => {
        const actor = buildActor({
            items: [
                { id: 'entry1', type: 'spellcastingEntry' },
                { id: 'entry2', type: 'spellcastingEntry' },
            ],
        })
        const form = new CreatureBuilderForm(actor)
        form.level = '1'

        await form.applySpellcasting({
            [Statistics.spellcasting]: Options.none,
        })

        expect(actor.deleteEmbeddedDocuments).toHaveBeenCalledWith('Item', [
            'entry1',
            'entry2',
        ])
    })

    it('creates a spellcasting item with computed DC', async () => {
        const form = new CreatureBuilderForm(buildActor())
        form.level = '1'
        await form.applySpellcasting({
            [Statistics.spellcasting]: Options.high,
        })

        const expectedValue = parseInt(
            statisticValues[Statistics.spellcasting]['1'][Options.high],
            10,
        )

        expect(Item.create).toHaveBeenCalledTimes(1)
        const [payload, options] = Item.create.mock.calls[0]
        expect(payload).toMatchObject({
            name: 'Arcane Innate loc:PF2EMONSTERMAKER.spells',
            type: 'spellcastingEntry',
            system: {
                spelldc: {
                    value: expectedValue,
                    dc: expectedValue + 8,
                },
            },
        })
        expect(options).toEqual({ parent: form.actor })
    })

    it('updates skills for non-none options', async () => {
        const actor = buildActor()
        const form = new CreatureBuilderForm(actor)
        form.level = '1'

        const formData = Object.fromEntries(
            Skills.map((skill) => [skill, Options.none]),
        )
        formData[Statistics.acrobatics] = Options.moderate

        const flattenSpy = vi.fn(flattenObject)
        ;(globalThis as any).foundry.utils.flattenObject = flattenSpy

        await form.applySkills(formData)

        const expectedValue = parseInt(
            statisticValues[Statistics.acrobatics]['1'][Options.moderate],
            10,
        )
        expect(flattenSpy).toHaveBeenCalledWith({
            'system.skills.acrobatics': { base: expectedValue },
        })
        expect(actor.update).toHaveBeenCalledTimes(1)
        expect(actor.update).toHaveBeenCalledWith({
            'system.skills.acrobatics.base': expectedValue,
        })
    })

    it('creates lore items for valid entries', async () => {
        const form = new CreatureBuilderForm(buildActor())
        form.level = '1'
        await form.applyLoreSkills({
            loreName0: '  Sailing ',
            loreLevel0: Options.moderate,
            loreName1: '',
            loreLevel1: Options.high,
            loreName2: 'Underworld',
            loreLevel2: Options.none,
        })

        const expectedValue = parseInt(
            statisticValues[Statistics.acrobatics]['1'][Options.moderate],
            10,
        )
        expect(Item.create).toHaveBeenCalledTimes(1)
        const [payload, options] = Item.create.mock.calls[0]
        expect(payload).toMatchObject({
            name: 'Sailing Lore',
            type: 'lore',
            system: { mod: { value: expectedValue } },
        })
        expect(options).toEqual({ parent: form.actor })
    })

    it('creates the other lore items when one cannot be added', async () => {
        const form = new CreatureBuilderForm(buildActor())
        form.level = '1'
        Item.create.mockImplementation(async (data: { name?: string }) => {
            if (data.name === 'Broken Lore') {
                throw new Error('invalid lore')
            }
            return { id: 'lore-id' }
        })

        await expect(
            form.applyLoreSkills({
                loreName0: 'Sailing',
                loreLevel0: Options.moderate,
                loreName1: 'Broken',
                loreLevel1: Options.high,
                loreName2: 'Underworld',
                loreLevel2: Options.low,
            }),
        ).resolves.toBeUndefined()

        expect(Item.create).toHaveBeenCalledTimes(3)
        expect(Item.create.mock.calls.map((call) => call[0].name)).toEqual([
            'Sailing Lore',
            'Broken Lore',
            'Underworld Lore',
        ])
        expect(globalLog).toHaveBeenCalledWith(
            true,
            'Failed to add lore "Broken Lore"',
            expect.any(Error),
        )
    })

    it('detects actor stats, skills, and spellcasting', () => {
        const actor = buildActor({
            system: {
                details: { level: { value: 1 } },
                abilities: { str: { mod: 5 } },
                attributes: { hp: { max: 20 }, ac: { value: 15 } },
                perception: { mod: 10 },
                saves: {
                    fortitude: { value: 7 },
                    reflex: { value: 7 },
                    will: { value: 7 },
                },
                skills: { athletics: { base: 7 } },
            },
            items: [
                {
                    type: 'spellcastingEntry',
                    system: { spelldc: { dc: 17 } },
                },
            ],
        })
        const form = new CreatureBuilderForm(actor)
        const detected = form.detectActorStats()
        expect(detected[Statistics.str]).toBe(Options.extreme)
        expect(detected[Statistics.hp]).toBe(Options.moderate)
        expect(detected[Statistics.per]).toBe(Options.high)
        expect(detected[Statistics.ac]).toBe(Options.moderate)
        expect(detected[Statistics.fort]).toBe(Options.moderate)
        expect(detected[Statistics.athletics]).toBe(Options.high)
        expect(detected[Statistics.spellcasting]).toBe(Options.high)
    })

    it('keeps exact values that fall between tiers as manual overrides', () => {
        const actor = buildActor({
            system: {
                details: { level: { value: 2 } },
                abilities: {
                    str: { mod: 2 },
                    dex: { mod: 3 },
                    con: { mod: -4 },
                },
                attributes: { hp: { max: 27 }, ac: { value: 17 } },
                perception: { mod: 9 },
                saves: {
                    fortitude: { value: 8 },
                    reflex: { value: 10 },
                    will: { value: 6 },
                },
                skills: { athletics: { base: 6 }, stealth: { base: 7 } },
            },
        })
        const form = new CreatureBuilderForm(actor)

        expect(form.detectActorStats()[Statistics.str]).toBe(Options.moderate)
        expect(form.detectActorOverrides()).toEqual({
            [Statistics.str]: '+2',
            [Statistics.hp]: '27',
            [Statistics.per]: '+9',
            [Statistics.ref]: '+10',
            [Statistics.wil]: '+6',
            [Statistics.athletics]: '+6',
        })
    })

    it('has no overrides when every value matches its tier', () => {
        const actor = buildActor({
            system: {
                details: { level: { value: 2 } },
                abilities: { str: { mod: 3 } },
                attributes: { hp: { max: 30 }, ac: { value: 18 } },
                perception: { mod: 11 },
            },
        })
        expect(new CreatureBuilderForm(actor).detectActorOverrides()).toEqual(
            {},
        )
    })

    it('keeps no values for a creature whose level is not in the tables', () => {
        const actor = buildActor({
            system: {
                details: { level: { value: 25 } },
                abilities: { str: { mod: 2 } },
                attributes: { hp: { max: 27 } },
            },
        })
        expect(new CreatureBuilderForm(actor).detectActorOverrides()).toEqual(
            {},
        )
    })

    it('skips values that are not whole numbers', () => {
        const actor = buildActor({
            system: {
                details: { level: { value: 2 } },
                abilities: { str: { mod: 2.5 } },
                perception: { mod: 'high' },
            },
        })
        expect(new CreatureBuilderForm(actor).detectActorOverrides()).toEqual(
            {},
        )
    })

    it('ignores Starfinder ability-modifier placeholders that are not authored skills', () => {
        const game = (globalThis as { game: { system?: { id: string } } }).game
        game.system = { id: 'sf2e' }
        try {
            const actor = buildActor({
                _source: {
                    system: {
                        skills: {
                            athletics: { base: 7 },
                            acrobatics: { base: 5 },
                            thievery: { base: null },
                        },
                    },
                },
                system: {
                    details: { level: { value: 1 } },
                    abilities: { dex: { mod: 4 }, int: { mod: 3 } },
                    skills: {
                        athletics: { base: 7 },
                        acrobatics: { base: 5 },
                        thievery: { base: 4 },
                        arcana: { base: 3 },
                        crafting: { base: 3 },
                        computers: { base: 3 },
                        piloting: { base: 4 },
                    },
                },
            })
            const detected = new CreatureBuilderForm(actor).detectActorStats()

            expect(detected[Statistics.athletics]).toBe(Options.high)
            expect(detected[Statistics.acrobatics]).toBeDefined()
            expect(detected[Statistics.thievery]).toBeDefined()
            expect(detected[Statistics.arcana]).toBeUndefined()
            expect(detected[Statistics.crafting]).toBeUndefined()
            expect(detected[Statistics.computers]).toBeUndefined()
            expect(detected[Statistics.piloting]).toBeUndefined()
        } finally {
            game.system = undefined
        }
    })

    it('detects spellcasting tradition and caster type', () => {
        const actor = buildActor({
            system: {
                details: { level: { value: 5 } },
            },
            items: [
                {
                    type: 'spellcastingEntry',
                    system: {
                        spelldc: { dc: 22 },
                        tradition: { value: 'divine' },
                        prepared: { value: 'prepared' },
                    },
                },
            ],
        })
        const form = new CreatureBuilderForm(actor)
        const detected = form.detectActorStats()
        expect(detected[Statistics.spellcasting]).toBe(Options.high)
        expect(detected[Statistics.spellcastingTradition]).toBe(
            MagicalTradition.divine,
        )
        expect(detected[Statistics.spellcastingType]).toBe(CasterType.prepared)
    })

    it('updates existing spellcasting entry with expanded slots when actor has one', async () => {
        const customSlots = {
            slot0: { max: 7, value: 7, prepared: [] },
            slot1: { max: 5, value: 5, prepared: [] },
            slot2: { max: 4, value: 4, prepared: [] },
        }
        const actor = buildActor({
            system: {
                details: { level: { value: 5 } },
            },
            items: [
                {
                    id: 'entry1',
                    type: 'spellcastingEntry',
                    system: {
                        spelldc: { dc: 22 },
                        tradition: { value: 'divine' },
                        prepared: { value: 'prepared' },
                        slots: customSlots,
                    },
                },
            ],
        })
        const form = new CreatureBuilderForm(actor)
        form.level = '5'

        form.detectActorStats()

        await form.applySpellcasting({
            [Statistics.spellcasting]: Options.high,
            [Statistics.spellcastingTradition]: MagicalTradition.divine,
            [Statistics.spellcastingType]: CasterType.prepared,
        })

        // Clone already has entry + spells; we update it, do not create
        expect(Item.create).not.toHaveBeenCalled()
        expect(actor.updateEmbeddedDocuments).toHaveBeenCalledWith(
            'Item',
            expect.arrayContaining([
                expect.objectContaining({
                    _id: 'entry1',
                    'system.spelldc.value': expect.any(Number),
                    'system.tradition.value': 'divine',
                    'system.prepared.value': 'prepared',
                    'system.slots': expect.any(Object),
                }),
            ]),
        )
    })

    it('updates spellcasting entry name when updating existing entry from clone', async () => {
        const actor = buildActor({
            system: { details: { level: { value: 5 } } },
            items: [
                {
                    id: 'entry1',
                    type: 'spellcastingEntry',
                    name: 'Arcane Prepared Spells',
                    system: {
                        spelldc: { dc: 22 },
                        tradition: { value: 'arcane' },
                        prepared: { value: 'prepared' },
                        slots: {
                            slot0: { max: 5, value: 5, prepared: [] },
                        },
                    },
                },
            ],
        })
        const form = new CreatureBuilderForm(actor)
        form.level = '5'

        await form.applySpellcasting({
            [Statistics.spellcasting]: Options.high,
            [Statistics.spellcastingTradition]: MagicalTradition.divine,
            [Statistics.spellcastingType]: CasterType.spontaneous,
        })

        expect(actor.updateEmbeddedDocuments).toHaveBeenCalledWith(
            'Item',
            expect.arrayContaining([
                expect.objectContaining({
                    _id: 'entry1',
                    name: 'Divine Spontaneous loc:PF2EMONSTERMAKER.spells',
                    'system.tradition.value': 'divine',
                    'system.prepared.value': 'spontaneous',
                }),
            ]),
        )
    })

    it('generates new slots when no detected slots exist', async () => {
        const actor = buildActor({
            system: {
                details: { level: { value: 5 } },
            },
            items: [], // No spellcasting entry to detect
        })
        const form = new CreatureBuilderForm(actor)
        form.level = '5'

        // Detect stats (will not find any slots)
        form.detectActorStats()

        // Apply spellcasting
        await form.applySpellcasting({
            [Statistics.spellcasting]: Options.high,
            [Statistics.spellcastingTradition]: MagicalTradition.arcane,
            [Statistics.spellcastingType]: CasterType.spontaneous,
        })

        expect(Item.create).toHaveBeenCalledTimes(1)
        const [payload] = Item.create.mock.calls[0]
        // Should have generated slots for level 5 spontaneous caster
        expect(payload.system.slots.slot0.max).toBe(5)
        expect(payload.system.slots.slot1.max).toBe(4)
        expect(payload.system.slots.slot2.max).toBe(4)
        expect(payload.system.slots.slot3.max).toBe(3)
    })

    it('detects the actor size and defaults to medium', () => {
        const huge = new CreatureBuilderForm(
            buildActor({
                system: { traits: { size: { value: 'huge' } } },
            }),
        )
        expect(huge.detectSize()).toBe('huge')

        const slug = new CreatureBuilderForm(
            buildActor({
                system: { traits: { size: { value: 'gargantuan' } } },
            }),
        )
        expect(slug.detectSize()).toBe('grg')

        const blank = new CreatureBuilderForm(buildActor())
        expect(blank.detectSize()).toBe('med')

        const fresh = new CreatureBuilderForm(
            buildActor({
                system: { traits: { size: { value: 'lg' } } },
            }),
            { useDefaultLevel: true },
        )
        expect(fresh.detectSize()).toBe('med')
    })

    it('detects traits from the actor', () => {
        const actor = buildActor({
            system: { traits: { value: ['undead'] } },
        })
        const form = new CreatureBuilderForm(actor)
        expect(form.detectTraits()).toEqual(['undead'])
    })

    it('returns empty traits when none are present', () => {
        const form = new CreatureBuilderForm(buildActor())
        expect(form.detectTraits()).toEqual([])
    })

    it('ignores existing attacks when starting from a blank creature', () => {
        const actor = buildActor({
            items: [
                {
                    type: 'melee',
                    name: 'Jaws',
                    system: { bonus: { value: 9 } },
                },
            ],
        })
        const form = new CreatureBuilderForm(actor, { useDefaultLevel: true })
        expect(form.detectAttacks()).toEqual([])
    })

    it('detects attacks from an existing creature', () => {
        const actor = buildActor({
            system: { details: { level: { value: 1 } } },
            items: [
                {
                    type: 'melee',
                    name: '  Jaws ',
                    toObject() {
                        return {
                            _id: 'old-jaws',
                            name: 'Jaws',
                            img: 'icons/jaws.webp',
                            system: this.system,
                            flags: { pf2e: { linkedWeapon: 'jaws' } },
                            effects: [{ name: 'Grab' }],
                        }
                    },
                    system: {
                        bonus: { value: 9 },
                        traits: { value: ['ranged', 'agile'] },
                        attackEffects: { value: ['grab'] },
                        damageRolls: {
                            bleed: {
                                damage: '1d4',
                                damageType: 'bleed',
                                category: 'persistent',
                            },
                            splash: {
                                damage: '1',
                                damageType: '  ',
                                category: 'splash',
                            },
                            note: { damage: 2, category: null },
                            jaws: {
                                damage: '1d6+3',
                                damageType: 'piercing',
                                category: null,
                            },
                        },
                    },
                },
                { type: 'melee' },
                {
                    type: 'melee',
                    name: 'Tail',
                    system: {
                        bonus: { value: 7 },
                        traits: { value: ['melee'] },
                        damageRolls: {
                            tail: {
                                damage: '1d6+2',
                                damageType: '   ',
                                category: null,
                            },
                        },
                    },
                },
                { type: 'lore', name: 'Sailing Lore' },
            ],
        })
        const form = new CreatureBuilderForm(actor)
        const attacks = form.detectAttacks()
        expect(attacks).toMatchObject([
            {
                name: 'Jaws',
                bonus: Options.high,
                damage: Options.high,
                damageType: 'piercing',
            },
            {
                name: 'loc:PF2EMONSTERMAKER.strike',
                bonus: Options.moderate,
                damage: Options.moderate,
                damageType: 'bludgeoning',
            },
            {
                name: 'Tail',
                bonus: Options.moderate,
                damage: Options.moderate,
                damageType: 'bludgeoning',
            },
        ])
        expect(JSON.parse(attacks[0].source)).toMatchObject({
            sourceLevel: '1',
            bonusTier: Options.high,
            damageTier: Options.high,
            bonus: 9,
            item: {
                name: 'Jaws',
                type: 'melee',
                img: 'icons/jaws.webp',
                flags: { pf2e: { linkedWeapon: 'jaws' } },
                effects: [{ name: 'Grab' }],
                system: {
                    traits: { value: ['ranged', 'agile'] },
                    attackEffects: { value: ['grab'] },
                },
            },
        })
        expect(JSON.parse(attacks[0].source).item._id).toBeUndefined()
        expect(JSON.parse(attacks[1].source).bonus).toBeNull()
        expect(JSON.parse(attacks[2].source)).toMatchObject({
            sourceLevel: '1',
            bonusTier: Options.moderate,
            damageTier: Options.moderate,
            bonus: 7,
            item: {
                name: 'Tail',
                type: 'melee',
                system: {
                    traits: { value: ['melee'] },
                    damageRolls: {
                        tail: { damage: '1d6+2', damageType: '   ' },
                    },
                },
            },
        })
    })

    it('uses the item itself when document data is missing', () => {
        const actor = buildActor({
            system: { details: { level: { value: 1 } } },
            items: [
                {
                    type: 'melee',
                    name: 'Horn',
                    toObject: () => 'nope',
                    img: 'icons/horn.webp',
                    flags: { pf2e: { linkedWeapon: 'horn' } },
                    effects: [{ name: 'Push' }],
                    system: {
                        bonus: { value: 5 },
                        traits: { value: ['melee'] },
                        damageRolls: {
                            horn: {
                                damage: '1d4+2',
                                damageType: 'bludgeoning',
                                category: null,
                            },
                        },
                    },
                },
            ],
        })
        const form = new CreatureBuilderForm(actor)
        const [attack] = form.detectAttacks()
        expect(attack).toMatchObject({
            name: 'Horn',
            bonus: Options.low,
            damage: Options.low,
            damageType: 'bludgeoning',
        })
        expect(JSON.parse(attack.source).item).toMatchObject({
            name: 'Horn',
            img: 'icons/horn.webp',
            flags: { pf2e: { linkedWeapon: 'horn' } },
            effects: [{ name: 'Push' }],
            system: {
                traits: { value: ['melee'] },
                damageRolls: { horn: { damage: '1d4+2' } },
            },
        })
    })

    function actorWithJaws() {
        return buildActor({
            system: { details: { level: { value: 1 } } },
            items: [
                {
                    type: 'melee',
                    name: 'Jaws',
                    img: 'icons/jaws.webp',
                    flags: { pf2e: { linkedWeapon: 'jaws' } },
                    effects: [{ name: 'Grab' }],
                    system: {
                        bonus: { value: 8 },
                        traits: {
                            value: ['melee', 'reach-10'],
                            otherTags: ['custom'],
                        },
                        attackEffects: { value: ['grab'] },
                        description: { value: 'A bite.' },
                        damageRolls: {
                            bleed: {
                                damage: '1d6+2',
                                damageType: 'bleed',
                                category: 'persistent',
                            },
                            jaws: {
                                damage: '1d8+4',
                                damageType: 'piercing',
                                category: null,
                            },
                            fire: {
                                damage: '1d4',
                                damageType: 'fire',
                                category: null,
                            },
                        },
                    },
                },
            ],
        })
    }

    it('keeps a copied strike when the level and tiers stay the same', async () => {
        const form = new CreatureBuilderForm(actorWithJaws())
        const [detected] = form.detectAttacks()
        expect(detected.bonus).toBe(Options.high)
        expect(detected.damage).toBe(Options.extreme)
        form.level = '1'
        await form.applyManualAttacks({
            attackName0: '  Fangs ',
            attackBonus0: detected.bonus,
            attackDamage0: detected.damage,
            attackDamageType0: 'slashing',
            attackSource0: detected.source,
        })

        expect(Item.create).toHaveBeenCalledTimes(1)
        expect(Item.create.mock.calls[0][0]).toMatchObject({
            name: 'Fangs',
            type: 'melee',
            img: 'icons/jaws.webp',
            flags: { pf2e: { linkedWeapon: 'jaws' } },
            effects: [{ name: 'Grab' }],
            system: {
                traits: { value: ['melee', 'reach-10'], otherTags: ['custom'] },
                attackEffects: { value: ['grab'] },
                description: { value: 'A bite.' },
                bonus: { value: 8 },
                damageRolls: {
                    bleed: {
                        damage: '1d6+2',
                        damageType: 'bleed',
                        category: 'persistent',
                    },
                    jaws: {
                        damage: '1d8+4',
                        damageType: 'piercing',
                        category: null,
                    },
                    fire: { damage: '1d4', damageType: 'fire', category: null },
                },
            },
        })
    })

    it('scales a copied strike from the tiers selected in the list', async () => {
        const form = new CreatureBuilderForm(actorWithJaws())
        const [detected] = form.detectAttacks()
        form.level = '5'
        await form.applyManualAttacks({
            attackName0: 'Jaws',
            attackBonus0: detected.bonus,
            attackDamage0: Options.low,
            attackDamageType0: 'slashing',
            attackSource0: detected.source,
        })

        expect(Item.create.mock.calls[0][0].system).toMatchObject({
            traits: { value: ['melee', 'reach-10'] },
            attackEffects: { value: ['grab'] },
            bonus: { value: 14 },
            damageRolls: {
                bleed: { damage: '1d6+2', damageType: 'bleed' },
                jaws: { damage: '2d8+6', damageType: 'piercing' },
                fire: { damage: '1d4', damageType: 'fire' },
            },
        })
    })

    it('builds a table strike when the copied source is blank', async () => {
        const form = new CreatureBuilderForm(buildActor())
        form.level = '5'
        await form.applyManualAttacks({
            attackName0: 'Bite',
            attackBonus0: Options.low,
            attackDamage0: Options.low,
            attackDamageType0: 'slashing',
            attackSource0: '   ',
        })

        expect(Item.create.mock.calls[0][0].system).toMatchObject({
            bonus: { value: 11 },
            damageRolls: {
                strikeDamageID: {
                    damage: '2d4+6',
                    damageType: 'slashing',
                },
            },
        })
    })

    it('detects speeds and senses from actor source data', () => {
        const actor = buildActor({
            _source: {
                system: {
                    attributes: {
                        speed: {
                            value: 0,
                            otherSpeeds: [{ type: 'fly', value: 40 }],
                        },
                    },
                    perception: {
                        senses: [
                            { type: 'scent', acuity: 'imprecise', range: 30 },
                        ],
                    },
                },
            },
            system: {
                attributes: { speed: { value: 25 } },
                perception: { senses: [{ type: 'darkvision' }] },
            },
        })
        const form = new CreatureBuilderForm(actor)
        expect(form.detectSpeeds()).toEqual([{ type: 'fly', value: 40 }])
        expect(form.detectSenses()).toEqual([
            { type: 'scent', acuity: 'imprecise', range: 30 },
        ])

        const fresh = new CreatureBuilderForm(buildActor())
        expect(fresh.detectSpeeds()).toEqual([{ type: 'land', value: 25 }])
        expect(fresh.detectSenses()).toEqual([])

        const defaults = new CreatureBuilderForm(actor, {
            useDefaultLevel: true,
        })
        expect(defaults.detectSpeeds()).toEqual([{ type: 'land', value: 25 }])
        expect(defaults.detectSenses()).toEqual([])
    })

    it('reads and writes immunities, resistances, and weaknesses', () => {
        const actor = buildActor({
            _source: {
                system: {
                    attributes: {
                        immunities: [
                            { type: 'fire', exceptions: ['cold'] },
                            { type: 'custom', exceptions: [] },
                        ],
                        resistances: [
                            {
                                type: 'physical',
                                value: 5,
                                exceptions: ['adamantine'],
                                doubleVs: ['silver', 'adamantine'],
                            },
                        ],
                        weaknesses: [
                            {
                                type: 'slashing',
                                value: 5,
                                exceptions: [{ label: 'Magical' }],
                            },
                        ],
                    },
                },
            },
            system: {
                attributes: {
                    immunities: [{ type: 'poison' }],
                    resistances: [],
                    weaknesses: [],
                },
            },
        })
        const form = new CreatureBuilderForm(actor)
        expect(form.detectIwr()).toEqual({
            immunities: [{ type: 'fire', exceptions: ['cold'], doubleVs: [] }],
            resistances: [
                {
                    type: 'physical',
                    value: 5,
                    exceptions: ['adamantine'],
                    doubleVs: ['silver'],
                },
            ],
            weaknesses: [],
            preserved: {
                immunities: [{ type: 'custom', exceptions: [] }],
                resistances: [],
                weaknesses: [
                    {
                        type: 'slashing',
                        value: 5,
                        exceptions: [{ label: 'Magical' }],
                    },
                ],
            },
        })
        expect(form.getData().iwrOpen).toBe(true)

        const fresh = new CreatureBuilderForm(buildActor())
        expect(fresh.detectIwr().immunities).toEqual([])
        expect(fresh.getData().iwrOpen).toBe(false)

        const defaults = new CreatureBuilderForm(actor, {
            useDefaultLevel: true,
        })
        expect(defaults.detectIwr().immunities).toEqual([])
        expect(defaults.getData().iwrOpen).toBe(false)

        expect(form.applyIwr({})).toEqual({})
        expect(
            form.applyIwr({
                iwrPresent: 'true',
                'immunity-0-type': 'fire',
                'immunity-0-exceptions': 'cold',
                'resistance-0-type': 'physical',
                'resistance-0-value': '5',
                'resistance-0-exceptions': 'adamantine',
                'resistance-0-doubleVs': 'silver',
                'weakness-0-type': 'fire',
                'weakness-0-value': '8',
                iwrPreserved: JSON.stringify({
                    immunities: [{ type: 'custom' }],
                    resistances: [],
                    weaknesses: [],
                }),
            }),
        ).toEqual({
            'system.attributes.immunities': [
                { type: 'fire', exceptions: ['cold'] },
                { type: 'custom' },
            ],
            'system.attributes.resistances': [
                {
                    type: 'physical',
                    value: 5,
                    exceptions: ['adamantine'],
                    doubleVs: ['silver'],
                },
            ],
            'system.attributes.weaknesses': [{ type: 'fire', value: 8 }],
        })
    })

    it('writes speeds and senses when the section is submitted', () => {
        const form = new CreatureBuilderForm(buildActor())
        expect(form.applyMovementAndSenses({})).toEqual({})
        expect(
            form.applyMovementAndSenses({
                movementSensesPresent: 'true',
                'speedType-land': 'land',
                'speedValue-land': '25',
                'speedType-climb': 'climb',
                'speedValue-climb': '20',
                senseType0: 'darkvision',
                senseType1: 'echolocation',
                senseRange1: '40',
            }),
        ).toEqual({
            'system.attributes.speed.value': 25,
            'system.attributes.speed.otherSpeeds': [
                { type: 'climb', value: 20 },
            ],
            'system.perception.senses': [
                { type: 'darkvision', acuity: 'precise' },
                { type: 'echolocation', acuity: 'precise', range: 40 },
            ],
        })
    })

    it('detects lore skills from actor items', () => {
        const actor = buildActor({
            system: { details: { level: { value: 1 } } },
            items: [
                {
                    type: 'lore',
                    name: 'Sailing Lore (expert)',
                    system: { mod: { value: 6 } },
                },
            ],
        })
        const form = new CreatureBuilderForm(actor)
        expect(form.detectLoreSkills()).toEqual([
            { name: 'Sailing', level: Options.moderate },
        ])
    })

    it('returns data used by the form template', () => {
        const actor = buildActor({
            name: 'Hero',
            system: { details: { level: { value: 1 } } },
        })
        const form = new CreatureBuilderForm(actor)
        vi.spyOn(form, 'detectActorStats').mockReturnValue({
            [Statistics.str]: Options.high,
        })
        vi.spyOn(form, 'detectTraits').mockReturnValue(['undead'])
        vi.spyOn(form, 'detectLoreSkills').mockReturnValue([
            { name: 'Sailing', level: Options.moderate },
        ])

        const data = form.getData()
        expect(
            (globalThis as any).Handlebars.registerHelper,
        ).not.toHaveBeenCalled()
        form.getData()
        expect(
            (globalThis as any).Handlebars.registerHelper,
        ).not.toHaveBeenCalled()
        expect(data.name).toBe('Hero')
        expect(data.detectedStats).toEqual({
            [Statistics.str]: Options.high,
        })
        expect(data.detectedTraits).toEqual(['undead'])
        expect(data.detectedLoreSkills).toEqual([
            { name: 'Sailing', level: Options.moderate },
        ])
        expect(data.actorLevel).toBe('1')
    })

    it('omits spell lists from template data on Starfinder', () => {
        const game = (globalThis as { game: { system?: { id: string } } }).game
        game.system = { id: 'sf2e' }
        try {
            const form = new CreatureBuilderForm(buildActor())
            expect(form.getData().SpellLists).toBeNull()
        } finally {
            game.system = undefined
        }
    })

    it('registers Handlebars helpers only once', async () => {
        const { registerCreatureBuilderHelpers } = await import(
            './CreatureBuilderForm'
        )
        const registerHelper = (globalThis as any).Handlebars.registerHelper

        registerCreatureBuilderHelpers()
        registerCreatureBuilderHelpers()

        expect(registerHelper).toHaveBeenCalledTimes(1)
        expect(registerHelper).toHaveBeenCalledWith(
            'roadmapLabel',
            expect.any(Function),
        )
        const roadmapLabelHelper = registerHelper.mock.calls[0][1] as (
            key: string,
        ) => string
        expect(roadmapLabelHelper('PF2EMONSTERMAKER.custom.skirmisher')).toBe(
            'Skirmisher',
        )
    })

    it('formats roadmap labels for custom keys', async () => {
        const { roadmapLabel } = await import('./CreatureBuilderForm')

        expect(roadmapLabel('PF2EMONSTERMAKER.custom.tank')).toBe('Tank')
        expect(roadmapLabel('PF2EMONSTERMAKER.custom.tank-healer_v2_0')).toBe(
            'Tank Healer V2 0',
        )
        expect(roadmapLabel('PF2EMONSTERMAKER.custom._')).toBe(
            'PF2EMONSTERMAKER.custom._',
        )
        expect(roadmapLabel(null)).toBe('')
        expect(roadmapLabel('PF2EMONSTERMAKER.brute')).toBe(
            'loc:PF2EMONSTERMAKER.brute',
        )
    })

    it('updates existing spellcasting entry when slots are missing', async () => {
        const actor = buildActor({
            items: [
                {
                    id: 'entry1',
                    type: 'spellcastingEntry',
                    system: { spelldc: { dc: 18 } },
                },
            ],
        })
        const form = new CreatureBuilderForm(actor)
        form.level = '1'

        await form.applySpellcasting({
            [Statistics.spellcasting]: Options.high,
            [Statistics.spellcastingType]: CasterType.prepared,
        })

        expect(actor.updateEmbeddedDocuments).toHaveBeenCalledWith(
            'Item',
            expect.arrayContaining([
                expect.objectContaining({
                    _id: 'entry1',
                    'system.slots': expect.any(Object),
                }),
            ]),
        )
    })

    it('uses innate spell copy strategy when updating existing entry', async () => {
        const actor = buildActor({
            items: [
                {
                    id: 'entry1',
                    type: 'spellcastingEntry',
                    system: {
                        spelldc: { dc: 18 },
                        slots: { slot0: { max: 1, value: 1, prepared: [] } },
                    },
                },
            ],
        })
        const form = new CreatureBuilderForm(actor)
        form.level = '1'

        await form.applySpellcasting({
            [Statistics.spellcasting]: Options.high,
            [Statistics.spellcastingType]: CasterType.innate,
        })

        expect(actor.updateEmbeddedDocuments).toHaveBeenCalledWith(
            'Item',
            expect.arrayContaining([
                expect.objectContaining({
                    _id: 'entry1',
                    'system.slots': expect.any(Object),
                }),
            ]),
        )
    })

    it('falls back to generated slots when no spell copy strategy is available', async () => {
        const strategySpy = vi
            .spyOn(SpellCopyStrategies, 'createSpellCopyStrategy')
            .mockReturnValue(null)

        const actor = buildActor({
            items: [
                {
                    id: 'entry1',
                    type: 'spellcastingEntry',
                    system: {
                        spelldc: { dc: 18 },
                        slots: { slot0: { max: 1, value: 1, prepared: [] } },
                    },
                },
            ],
        })
        const form = new CreatureBuilderForm(actor)
        form.level = '1'

        await form.applySpellcasting({
            [Statistics.spellcasting]: Options.high,
            [Statistics.spellcastingType]: CasterType.innate,
        })

        expect(strategySpy).toHaveBeenCalled()
        expect(actor.updateEmbeddedDocuments).toHaveBeenCalledWith(
            'Item',
            expect.arrayContaining([
                expect.objectContaining({
                    _id: 'entry1',
                    'system.slots': expect.any(Object),
                }),
            ]),
        )

        strategySpy.mockRestore()
    })

    it('detects stats with clamped level and skill value fallback', () => {
        const actor = buildActor({
            system: {
                details: { level: { value: 999 } },
                skills: { acrobatics: { value: 6 } },
            },
            items: undefined,
        })
        const form = new CreatureBuilderForm(actor)

        const detected = form.detectActorStats()
        expect(detected[Statistics.acrobatics]).toBeDefined()
    })

    it('detects lore skills with unknown names and skips invalid entries', () => {
        const actor = buildActor({
            system: { details: { level: { value: 1 } } },
            items: [
                {
                    type: 'lore',
                    name: undefined,
                    system: { mod: { value: 6 } },
                },
                {
                    type: 'lore',
                    name: 'Zero Lore',
                    system: { mod: { value: 0 } },
                },
                {
                    type: 'spell',
                    name: 'Not Lore',
                    system: { mod: { value: 10 } },
                },
                {
                    type: 'lore',
                    name: 'NaN Lore',
                    system: { mod: { value: 'NaN' } },
                },
            ],
        })
        const form = new CreatureBuilderForm(actor)
        const detected = form.detectLoreSkills()

        expect(detected).toHaveLength(1)
        expect(detected[0]?.name).toBe('Unknown')
    })

    it('returns default level in getData when requested', () => {
        const actor = buildActor({
            name: 'Hero',
            system: { details: { level: { value: 1 } } },
        })
        const form = new CreatureBuilderForm(actor, { useDefaultLevel: true })

        const data = form.getData()
        expect(data.actorLevel).toBe(DefaultCreatureLevel)
    })

    it('exposes default options for the form', () => {
        const options = CreatureBuilderForm.DEFAULT_OPTIONS
        expect(options.classes).toContain('creatureBuilderForm')
        expect(options.id).toBe('creatureBuilderForm')
        expect(options.tag).toBe('form')
        expect(options.form.closeOnSubmit).toBe(true)
    })

    it('prepares template context from actor data', async () => {
        const form = new CreatureBuilderForm(
            buildActor({
                name: 'Hero',
                system: { details: { level: { value: 3 } } },
            }),
        )
        const context = await (form as any)._prepareContext({
            isFirstRender: true,
        })
        expect(context.name).toBe('Hero')
        expect(context.actorLevel).toBe('3')
        expect(context.Levels).toBeDefined()
    })

    it('flattens Application V2 form data before applying updates', async () => {
        const form = new CreatureBuilderForm(buildActor())
        const update = vi
            .spyOn(form as any, '_updateObject')
            .mockResolvedValue(undefined)
        const handler = CreatureBuilderForm.DEFAULT_OPTIONS.form.handler

        await handler.call(form, {} as Event, {} as HTMLFormElement, {
            object: {
                PF2EMONSTERMAKER: { name: 'Nested', level: '1' },
            },
        })

        expect(update).toHaveBeenCalledWith(expect.any(Object), {
            'PF2EMONSTERMAKER.name': 'Nested',
            'PF2EMONSTERMAKER.level': '1',
        })
    })

    it('exposes instance id getter', () => {
        const form = new CreatureBuilderForm(buildActor())
        expect(form.id).toMatch(/^creatureBuilderForm-\d+-[a-z0-9]+$/)
    })

    it('initializes the client UI after render', async () => {
        const actor = buildActor({
            system: { details: { level: { value: 2 } } },
        })
        const form = new CreatureBuilderForm(actor)
        const initSpy = vi
            .spyOn(CreatureBuilderFormUI.prototype, 'initialize')
            .mockImplementation(() => {})
        vi.spyOn(form, 'detectActorStats').mockReturnValue({
            [Statistics.str]: Options.high,
        })
        vi.spyOn(form, 'detectTraits').mockReturnValue(['undead'])
        vi.spyOn(form, 'detectLoreSkills').mockReturnValue([])

        await (form as any)._onRender({} as any, {} as any)

        expect(initSpy).toHaveBeenCalled()
    })

    it('uses the default level after render when the actor has no level', async () => {
        const actor = buildActor({ system: {} })
        const form = new CreatureBuilderForm(actor)
        const initSpy = vi
            .spyOn(CreatureBuilderFormUI.prototype, 'initialize')
            .mockImplementation(() => {})
        vi.spyOn(form, 'detectActorStats').mockReturnValue({})
        vi.spyOn(form, 'detectTraits').mockReturnValue([])
        vi.spyOn(form, 'detectLoreSkills').mockReturnValue([])

        await (form as any)._onRender({} as any, {} as any)

        expect(initSpy).toHaveBeenCalled()
        expect((form as any).formUI).not.toBeNull()
    })

    it('uses the default level when requested', async () => {
        const actor = buildActor({
            system: { details: { level: { value: 2 } } },
        })
        const form = new CreatureBuilderForm(actor, { useDefaultLevel: true })
        const initSpy = vi
            .spyOn(CreatureBuilderFormUI.prototype, 'initialize')
            .mockImplementation(() => {})

        await (form as any)._onRender({} as any, {} as any)

        // biome-ignore lint/complexity/useLiteralKeys: private property
        const actorLevel = (form['formUI'] as any).actorLevel
        expect(actorLevel).toBe(DefaultCreatureLevel)
        expect(initSpy).toHaveBeenCalled()
    })

    it('clears form UI reference on close', async () => {
        const form = new CreatureBuilderForm(buildActor())
        const destroy = vi.fn()
        // biome-ignore lint/complexity/useLiteralKeys: private property
        form['formUI'] = { destroy } as unknown as CreatureBuilderFormUI
        await form.close()
        expect(destroy).toHaveBeenCalledOnce()
        // biome-ignore lint/complexity/useLiteralKeys: private property
        expect(form['formUI']).toBeNull()
    })

    it('destroys the previous UI when the form renders again', async () => {
        const form = new CreatureBuilderForm(buildActor())
        const destroy = vi
            .spyOn(CreatureBuilderFormUI.prototype, 'destroy')
            .mockImplementation(() => {})
        vi.spyOn(
            CreatureBuilderFormUI.prototype,
            'initialize',
        ).mockImplementation(() => {})

        await (form as any)._onRender({} as any, {} as any)
        expect(destroy).not.toHaveBeenCalled()

        await (form as any)._onRender({} as any, {} as any)
        expect(destroy).toHaveBeenCalledOnce()

        destroy.mockRestore()
    })

    it('initializes the UI against the window element', async () => {
        const form = new CreatureBuilderForm(buildActor())
        const element = { id: 'window-root' }
        ;(form as any).element = element
        vi.spyOn(
            CreatureBuilderFormUI.prototype,
            'initialize',
        ).mockImplementation(() => {})

        await (form as any)._onRender({} as any, {} as any)

        // biome-ignore lint/complexity/useLiteralKeys: private property
        expect(form['formUI']?.['root']).toBe(element)
    })

    it('logs and returns when actor clone fails', async () => {
        const actor = buildActor()
        ;(actor as any).clone = vi.fn().mockResolvedValue(null)
        const form = new CreatureBuilderForm(actor)

        // biome-ignore lint/complexity/useLiteralKeys: protected property
        await form['_updateObject'](undefined as unknown as Event, {
            [Statistics.name]: 'New Monster',
            [Statistics.level]: '1',
        })

        expect(globalLog).toHaveBeenCalledWith(true, 'Failed to clone actor')
    })

    it('keeps copied attacks and removes lore from the clone', async () => {
        const originalActor = buildActor({
            system: { details: { level: { value: 1 } } },
            items: [{ id: 'strike1', type: 'melee', name: 'Jaws' }],
        })
        const newActor = buildActor({
            items: [
                { id: 'strike1', type: 'melee' },
                { id: 'lore1', type: 'lore' },
                { id: 'spell1', type: 'spell' },
            ],
            deleteEmbeddedDocuments: vi.fn().mockResolvedValue(undefined),
        })
        ;(originalActor as any).clone = vi.fn().mockResolvedValue(newActor)
        const form = new CreatureBuilderForm(originalActor)

        vi.spyOn(form, 'applyHitPoints').mockReturnValue({
            'system.attributes.hp.value': 20,
        })
        vi.spyOn(form, 'applyStrike').mockResolvedValue(undefined)
        vi.spyOn(form, 'applySpellcasting').mockResolvedValue(undefined)
        vi.spyOn(form, 'applySkills').mockResolvedValue(undefined)
        vi.spyOn(form, 'applyLoreSkills').mockResolvedValue(undefined)

        // biome-ignore lint/complexity/useLiteralKeys: protected
        await form['_updateObject'](undefined as unknown as Event, {
            [Statistics.name]: 'Test',
            [Statistics.level]: '1',
        })

        expect(newActor.deleteEmbeddedDocuments).toHaveBeenCalledWith('Item', [
            'strike1',
            'lore1',
        ])
        expect(form.applyStrike).not.toHaveBeenCalled()
    })

    it('rebuilds copied attacks from the form list at the selected level', async () => {
        const originalActor = buildActor({
            system: { details: { level: { value: 1 } } },
            items: [{ id: 'source-jaws', type: 'melee', name: 'Jaws' }],
        })
        const newActor = buildActor({
            items: [
                { id: 'jaws', type: 'melee', name: 'Jaws' },
                { id: 'nameless', type: 'melee' },
            ],
            deleteEmbeddedDocuments: vi.fn().mockResolvedValue(undefined),
        })
        ;(originalActor as any).clone = vi.fn().mockResolvedValue(newActor)
        const form = new CreatureBuilderForm(originalActor)
        vi.spyOn(form, 'applyHitPoints').mockReturnValue({
            'system.attributes.hp.value': 1,
        })
        const strike = vi
            .spyOn(form, 'applyStrike')
            .mockResolvedValue(undefined)
        vi.spyOn(form, 'applySpellcasting').mockResolvedValue(undefined)
        vi.spyOn(form, 'applySkills').mockResolvedValue(undefined)
        vi.spyOn(form, 'applyLoreSkills').mockResolvedValue(undefined)

        // biome-ignore lint/complexity/useLiteralKeys: protected
        await form['_updateObject'](undefined as unknown as Event, {
            [Statistics.name]: 'Scaled',
            [Statistics.level]: '5',
            attackName0: 'Jaws',
            attackBonus0: Options.high,
            attackDamage0: Options.high,
            attackDamageType0: 'slashing',
            attackSource0: JSON.stringify({
                sourceLevel: '1',
                bonusTier: Options.high,
                damageTier: Options.high,
                bonus: 8,
                item: {
                    name: 'Jaws',
                    type: 'melee',
                    img: 'icons/jaws.webp',
                    flags: { pf2e: { linkedWeapon: 'abc' } },
                    effects: [{ name: 'Grab' }],
                    system: {
                        traits: {
                            value: ['ranged', 'agile'],
                            otherTags: ['custom'],
                        },
                        attackEffects: { value: ['grab'] },
                        bonus: { value: 8 },
                        damageRolls: {
                            bleed: {
                                damage: '1d6+2',
                                damageType: 'bleed',
                                category: 'persistent',
                            },
                            jaws: {
                                damage: '1d6+4',
                                damageType: 'piercing',
                                category: null,
                            },
                            fire: {
                                damage: '1d4',
                                damageType: 'fire',
                                category: null,
                            },
                        },
                    },
                },
            }),
            attackName1: 'Bite',
            attackBonus1: Options.low,
            attackDamage1: Options.low,
        })

        expect(strike).not.toHaveBeenCalled()
        expect(newActor.deleteEmbeddedDocuments).toHaveBeenCalledWith('Item', [
            'jaws',
            'nameless',
        ])
        expect(Item.create.mock.calls.map((call) => call[0].name)).toEqual([
            'Jaws',
            'Bite',
        ])
        expect(Item.create.mock.calls[0][0]).toMatchObject({
            img: 'icons/jaws.webp',
            flags: { pf2e: { linkedWeapon: 'abc' } },
            effects: [{ name: 'Grab' }],
            system: {
                traits: { value: ['ranged', 'agile'] },
                attackEffects: { value: ['grab'] },
                bonus: { value: 14 },
                damageRolls: {
                    bleed: { damage: '1d6+2', category: 'persistent' },
                    jaws: { damage: '2d6+8', damageType: 'piercing' },
                    fire: { damage: '1d4', damageType: 'fire' },
                },
            },
        })
        expect(Item.create.mock.calls[1][0].system).toMatchObject({
            bonus: { value: 11 },
            damageRolls: {
                strikeDamageID: { damage: '2d4+6', damageType: 'bludgeoning' },
            },
        })
    })

    it('still adds the other items when spellcasting fails', async () => {
        const originalActor = buildActor({
            system: { details: { level: { value: 1 } } },
        })
        const newActor = buildActor({
            deleteEmbeddedDocuments: vi.fn().mockResolvedValue(undefined),
        })
        ;(originalActor as any).clone = vi.fn().mockResolvedValue(newActor)
        const form = new CreatureBuilderForm(originalActor)
        vi.spyOn(form, 'applyHitPoints').mockReturnValue({
            'system.attributes.hp.value': 1,
        })
        vi.spyOn(form, 'applySpellcasting').mockRejectedValue(
            new Error('bad entry'),
        )
        const strike = vi
            .spyOn(form, 'applyStrike')
            .mockResolvedValue(undefined)
        const dropped = vi
            .spyOn(form, 'applyDroppedItems')
            .mockResolvedValue([])
        vi.spyOn(form, 'applySkills').mockResolvedValue(undefined)
        vi.spyOn(form, 'applyLoreSkills').mockResolvedValue(undefined)

        // biome-ignore lint/complexity/useLiteralKeys: protected property
        await form['_updateObject'](undefined as unknown as Event, {
            [Statistics.name]: 'Test',
            [Statistics.level]: '1',
        })

        expect(strike).toHaveBeenCalled()
        expect(dropped).toHaveBeenCalled()
        expect(globalLog).toHaveBeenCalledWith(
            true,
            'Failed to apply spellcasting',
            expect.any(Error),
        )
    })

    it('creates a new actor via clone and applies updates', async () => {
        const originalActor = buildActor({
            system: {
                details: { level: { value: 1 } },
                perception: { senses: [{ type: 'darkvision' }] },
                movement: { land: 25 },
            },
        })
        const newActor = buildActor({
            deleteEmbeddedDocuments: vi.fn().mockResolvedValue(undefined),
        })
        ;(originalActor as any).clone = vi.fn().mockResolvedValue(newActor)
        const form = new CreatureBuilderForm(originalActor)

        vi.spyOn(form, 'applyHitPoints').mockReturnValue({
            'system.attributes.hp.value': 123,
        })
        vi.spyOn(form, 'applyStrike').mockResolvedValue(undefined)
        vi.spyOn(form, 'applySpellcasting').mockResolvedValue(undefined)
        vi.spyOn(form, 'applySkills').mockResolvedValue(undefined)
        vi.spyOn(form, 'applyLoreSkills').mockResolvedValue(undefined)

        // biome-ignore lint/complexity/useLiteralKeys: protected property
        await form['_updateObject'](undefined as unknown as Event, {
            [Statistics.name]: 'New Monster',
            [Statistics.level]: '1',
            [Statistics.str]: Options.high,
            'PF2EMONSTERMAKER.traits': 'Undead, Fiend',
        })

        const expectedStr = parseInt(
            statisticValues[Statistics.str]['1'][Options.high],
            10,
        )

        expect(
            (originalActor as unknown as { clone: ReturnType<typeof vi.fn> })
                .clone,
        ).toHaveBeenCalledWith(
            expect.objectContaining({
                name: 'New Monster',
                'prototypeToken.name': 'New Monster',
                'system.abilities.str.mod': expectedStr,
                'system.details.level.value': 1,
                'system.traits.value': ['undead', 'fiend'],
                'system.attributes.hp.value': 123,
            }),
            { save: true },
        )
        expect(newActor.sheet.render).toHaveBeenCalledWith(true)
        expect(form.actor).toBe(originalActor)
    })

    it('copies portrait and token images onto the cloned actor', async () => {
        const originalActor = buildActor({ img: 'actors/old.webp' })
        const newActor = buildActor({
            deleteEmbeddedDocuments: vi.fn().mockResolvedValue(undefined),
        })
        ;(originalActor as any).clone = vi.fn().mockResolvedValue(newActor)
        const form = new CreatureBuilderForm(originalActor)
        vi.spyOn(form, 'applyStrike').mockResolvedValue(undefined)
        vi.spyOn(form, 'applySpellcasting').mockResolvedValue(undefined)
        vi.spyOn(form, 'applySkills').mockResolvedValue(undefined)
        vi.spyOn(form, 'applyLoreSkills').mockResolvedValue(undefined)

        // biome-ignore lint/complexity/useLiteralKeys: protected property
        await form['_updateObject'](undefined as unknown as Event, {
            [Statistics.name]: 'New Monster',
            [Statistics.level]: '1',
            img: 'actors/portrait.webp',
            'prototypeToken.texture.src': 'actors/token.webp',
        })

        expect((originalActor as any).clone).toHaveBeenCalledWith(
            expect.objectContaining({
                img: 'actors/portrait.webp',
                'prototypeToken.texture.src': 'actors/token.webp',
            }),
            { save: true },
        )
    })

    it('records the current schema version on a new Starfinder creature', async () => {
        const game = (
            globalThis as unknown as { game: Record<string, unknown> }
        ).game
        const previousSettings = game.settings
        game.settings = {
            settings: {
                get: (key: string) =>
                    key === 'sf2e.worldSchemaVersion'
                        ? { default: 0.961 }
                        : undefined,
            },
        }
        game.system = { id: 'sf2e' }
        try {
            const originalActor = buildActor()
            const newActor = buildActor({
                deleteEmbeddedDocuments: vi.fn().mockResolvedValue(undefined),
            })
            ;(
                originalActor as unknown as { clone: ReturnType<typeof vi.fn> }
            ).clone = vi.fn().mockResolvedValue(newActor)
            const form = new CreatureBuilderForm(originalActor)
            vi.spyOn(form, 'applyStrike').mockResolvedValue(undefined)
            vi.spyOn(form, 'applySpellcasting').mockResolvedValue(undefined)
            vi.spyOn(form, 'applySkills').mockResolvedValue(undefined)
            vi.spyOn(form, 'applyLoreSkills').mockResolvedValue(undefined)

            // biome-ignore lint/complexity/useLiteralKeys: protected property
            await form['_updateObject'](undefined as unknown as Event, {
                [Statistics.name]: 'Alien',
                [Statistics.level]: '1',
            })

            expect(
                (
                    originalActor as unknown as {
                        clone: ReturnType<typeof vi.fn>
                    }
                ).clone,
            ).toHaveBeenCalledWith(
                expect.objectContaining({
                    'system._migration.version': 0.961,
                }),
                { save: true },
            )
        } finally {
            game.settings = previousSettings
            game.system = undefined
        }
    })

    it('applySpellList calls resolveAndApplySpellList for a valid spell list key', async () => {
        const resolverSpy = vi
            .spyOn(SpellListResolverModule, 'resolveAndApplySpellList')
            .mockResolvedValue(undefined)

        const actor = buildActor()
        const form = new CreatureBuilderForm(actor)
        const formData = { [Statistics.spellList]: 'pyromancer' }
        const slots = { slot0: { max: 5, value: 5, prepared: [] } }

        await form.applySpellList(formData, 'entry-1', slots, 'prepared')

        expect(resolverSpy).toHaveBeenCalledTimes(1)
        expect(resolverSpy).toHaveBeenCalledWith(
            expect.objectContaining({ name: 'Pyromancer' }),
            slots,
            'entry-1',
            'prepared',
            actor,
            form.level,
        )

        resolverSpy.mockRestore()
    })

    it('applySpellList logs when spell list key is not found', async () => {
        const resolverSpy = vi
            .spyOn(SpellListResolverModule, 'resolveAndApplySpellList')
            .mockResolvedValue(undefined)

        const form = new CreatureBuilderForm(buildActor())
        const formData = { [Statistics.spellList]: 'nonexistent-list' }

        await form.applySpellList(formData, 'entry-1', {}, 'prepared')

        expect(resolverSpy).not.toHaveBeenCalled()
        expect(globalLog).toHaveBeenCalledWith(
            true,
            'Spell list "nonexistent-list" not found',
        )

        resolverSpy.mockRestore()
    })

    it('applySpellcasting calls applySpellList when creating new entry', async () => {
        const actor = buildActor()
        const form = new CreatureBuilderForm(actor)
        form.level = '1'

        Item.create.mockResolvedValue({ id: 'new-entry-id' })

        const applySpellListSpy = vi
            .spyOn(form, 'applySpellList')
            .mockResolvedValue(undefined)

        await form.applySpellcasting({
            [Statistics.spellcasting]: Options.high,
            [Statistics.spellList]: 'pyromancer',
        })

        expect(applySpellListSpy).toHaveBeenCalledWith(
            expect.objectContaining({
                [Statistics.spellList]: 'pyromancer',
            }),
            'new-entry-id',
            expect.any(Object),
            expect.any(String),
        )

        applySpellListSpy.mockRestore()
    })

    it('returns the new spellcasting entry when the spell list fails', async () => {
        const form = new CreatureBuilderForm(buildActor())
        form.level = '1'
        Item.create.mockResolvedValue({ id: 'new-entry-id' })
        vi.spyOn(form, 'applySpellList').mockRejectedValue(
            new Error('bad spell'),
        )

        const created = await form.applySpellcasting({
            [Statistics.spellcasting]: Options.high,
            [Statistics.spellList]: 'pyromancer',
        })

        expect(created).toEqual({ id: 'new-entry-id' })
        expect(globalLog).toHaveBeenCalledWith(
            true,
            'Failed to apply spell list',
            expect.any(Error),
        )
    })

    it('returns the existing spellcasting entry when the spell list fails', async () => {
        const actor = buildActor({
            items: [
                {
                    id: 'entry1',
                    type: 'spellcastingEntry',
                    system: {
                        slots: { slot0: { max: 1, value: 1, prepared: [] } },
                    },
                },
            ],
        })
        const form = new CreatureBuilderForm(actor)
        form.level = '1'
        vi.spyOn(form, 'applySpellList').mockRejectedValue(
            new Error('bad spell'),
        )

        const updated = await form.applySpellcasting({
            [Statistics.spellcasting]: Options.high,
            [Statistics.spellcastingTradition]: MagicalTradition.arcane,
            [Statistics.spellcastingType]: CasterType.innate,
            [Statistics.spellList]: 'pyromancer',
        })

        expect(updated).toMatchObject({
            id: 'entry1',
            type: 'spellcastingEntry',
        })
        expect(globalLog).toHaveBeenCalledWith(
            true,
            'Failed to apply spell list',
            expect.any(Error),
        )
    })

    describe('form template and item drops', () => {
        it('uses the creature builder template', () => {
            expect(CreatureBuilderForm.PARTS.body.template).toContain(
                'creatureBuilderForm.html',
            )
            expect(CreatureBuilderForm.DEFAULT_OPTIONS.position).toEqual(
                expect.objectContaining({ width: 575, height: 620 }),
            )
            const css = readFileSync('public/styles/module.css', 'utf8')
            expect(css).toContain('min-width: 575px')
            expect(css).toContain('min-width: 405px')
            expect(CreatureBuilderForm.DEFAULT_OPTIONS.window.title).toBe(
                'PF2EMONSTERMAKER.title',
            )
            expect(CreatureBuilderForm.DEFAULT_OPTIONS.window.resizable).toBe(
                true,
            )
            expect(CreatureBuilderForm.PARTS.body.scrollable).toEqual([
                '.form-main',
            ])
        })

        it('binds item drops on the application element', async () => {
            const DragDrop = (globalThis as any).foundry.applications.ux
                .DragDrop
            DragDrop.instances = []
            const form = new CreatureBuilderForm(buildActor())
            vi.spyOn(
                CreatureBuilderFormUI.prototype,
                'destroy',
            ).mockImplementation(() => {})
            vi.spyOn(
                CreatureBuilderFormUI.prototype,
                'initialize',
            ).mockImplementation(() => {})
            const element = { id: 'drop-root' }
            ;(form as any).element = element
            await (form as any)._onRender({} as any, {} as any)

            expect(DragDrop.instances).toHaveLength(1)
            expect(DragDrop.instances[0].boundTo).toBe(element)
            expect(DragDrop.instances[0].config.dropSelector).toBe(
                '.creature-builder-drop-zone',
            )
            expect(DragDrop.instances[0].config.permissions.drop()).toBe(true)

            const onDrop = vi
                .spyOn(form as any, '_onDrop')
                .mockResolvedValue(undefined)
            DragDrop.instances[0].config.callbacks.drop({
                dataTransfer: { getData: () => '{}' },
            })
            expect(onDrop).toHaveBeenCalled()

            await (form as any)._onRender({} as any, {} as any)
            expect(DragDrop.instances).toHaveLength(2)
            expect(DragDrop.instances[1].boundTo).toBe(element)
        })

        it('passes the current dropdown values into the next render', async () => {
            const form = new CreatureBuilderForm(buildActor())
            vi.spyOn(
                CreatureBuilderFormUI.prototype,
                'destroy',
            ).mockImplementation(() => {})
            vi.spyOn(
                CreatureBuilderFormUI.prototype,
                'initialize',
            ).mockImplementation(() => {})
            const str = {
                id: 'window-creatureBuilderPF2EMONSTERMAKER.str',
                value: Options.low,
                getAttribute: (name: string) =>
                    name === 'name' ? Statistics.str : null,
            }
            const roadmap = {
                id: 'window-creatureBuilderRoadmap',
                value: 'TestRoadmap',
                getAttribute: () => null,
            }
            ;(form as any).element = {
                querySelectorAll: (selector: string) =>
                    selector === 'select' ? [str, roadmap] : [],
            }

            await (form as any)._preRender({}, {})
            await (form as any)._onRender({}, {})

            ;(form as any).element = {}
            await (form as any)._preRender({}, {})
            // biome-ignore lint/complexity/useLiteralKeys: private property
            expect(form['preservedControls']).toBeNull()

            // biome-ignore lint/complexity/useLiteralKeys: private property
            const preserved = form['formUI']?.['preservedControls']
            expect(preserved).toEqual({
                [Statistics.str]: Options.low,
                creatureBuilderRoadmap: 'TestRoadmap',
            })
        })

        it('preserves added attacks', async () => {
            const form = new CreatureBuilderForm(buildActor())
            vi.spyOn(
                CreatureBuilderFormUI.prototype,
                'destroy',
            ).mockImplementation(() => {})
            vi.spyOn(
                CreatureBuilderFormUI.prototype,
                'initialize',
            ).mockImplementation(() => {})
            const attackBonus = {
                id: 'window-creatureBuilderPF2EMONSTERMAKER.strikeBonus',
                value: Options.high,
                getAttribute: (name: string) =>
                    name === 'name' ? Statistics.strikeBonus : null,
            }
            ;(form as any).element = {
                querySelectorAll: (selector: string) => {
                    if (selector === 'select') return [attackBonus]
                    if (
                        selector ===
                        'input[type="text"][name], input[type="hidden"][name]'
                    ) {
                        return [
                            {
                                name: 'attackName0',
                                value: 'Bite',
                                getAttribute: (attr: string) =>
                                    attr === 'name' ? 'attackName0' : null,
                            },
                            {
                                name: 'attackSource0',
                                value: '{"item":{}}',
                                getAttribute: (attr: string) =>
                                    attr === 'name' ? 'attackSource0' : null,
                            },
                            {
                                name: 'PF2EMONSTERMAKER.name',
                                value: 'Hunter',
                                getAttribute: () => 'PF2EMONSTERMAKER.name',
                            },
                            {
                                value: 'skip',
                                getAttribute: () => null,
                            },
                        ]
                    }
                    if (selector === '[id$="manualAttacksContainer"]') {
                        return [{ id: 'window-manualAttacksContainer' }]
                    }
                    return []
                },
            }

            await (form as any)._preRender({}, {})
            await (form as any)._onRender({}, {})

            // biome-ignore lint/complexity/useLiteralKeys: private property
            expect(form['formUI']?.['preservedControls']).toEqual({
                [Statistics.strikeBonus]: Options.high,
                attackName0: 'Bite',
                attackSource0: '{"item":{}}',
                manualAttacksPresent: 'true',
            })
        })

        it('preserves the generate attacks checkbox', async () => {
            const form = new CreatureBuilderForm(buildActor())
            vi.spyOn(
                CreatureBuilderFormUI.prototype,
                'destroy',
            ).mockImplementation(() => {})
            vi.spyOn(
                CreatureBuilderFormUI.prototype,
                'initialize',
            ).mockImplementation(() => {})
            ;(form as any).element = {
                querySelectorAll: (selector: string) => {
                    if (selector === 'select') return []
                    if (selector === 'input[type="checkbox"][name]') {
                        return [
                            {
                                name: '',
                                checked: true,
                                getAttribute: () => null,
                            },
                            {
                                name: 'plain',
                                checked: true,
                            },
                            {
                                checked: false,
                                name: GENERATE_ATTACKS_FROM_WEAPONS,
                                getAttribute: (attr: string) =>
                                    attr === 'name'
                                        ? GENERATE_ATTACKS_FROM_WEAPONS
                                        : null,
                            },
                            {
                                name: 'other-toggle',
                                checked: true,
                                getAttribute: () => '',
                            },
                        ]
                    }
                    return []
                },
            }

            await (form as any)._preRender({}, {})
            await (form as any)._onRender({}, {})

            // biome-ignore lint/complexity/useLiteralKeys: private property
            expect(form['formUI']?.['preservedControls']).toEqual({
                plain: 'true',
                [GENERATE_ATTACKS_FROM_WEAPONS]: 'false',
                'other-toggle': 'true',
            })
        })

        it('preserves speed and sense inputs', async () => {
            const form = new CreatureBuilderForm(buildActor())
            vi.spyOn(
                CreatureBuilderFormUI.prototype,
                'destroy',
            ).mockImplementation(() => {})
            vi.spyOn(
                CreatureBuilderFormUI.prototype,
                'initialize',
            ).mockImplementation(() => {})
            ;(form as any).element = {
                querySelectorAll: (selector: string) => {
                    if (!selector.startsWith('input[name^="speedType-"]')) {
                        return []
                    }
                    return [
                        {
                            name: 'speedType-land',
                            value: 'land',
                            getAttribute: (attr: string) =>
                                attr === 'name' ? 'speedType-land' : null,
                        },
                        {
                            name: 'speedValue-land',
                            value: '25',
                            getAttribute: (attr: string) =>
                                attr === 'name' ? 'speedValue-land' : null,
                        },
                        {
                            name: 'senseRange0',
                            value: '30',
                            getAttribute: () => null,
                        },
                        {
                            value: 'skip',
                            getAttribute: () => '',
                        },
                    ]
                },
            }

            await (form as any)._preRender({}, {})
            await (form as any)._onRender({}, {})

            // biome-ignore lint/complexity/useLiteralKeys: private property
            expect(form['formUI']?.['preservedControls']).toEqual({
                'speedType-land': 'land',
                'speedValue-land': '25',
                senseRange0: '30',
            })
        })
    })

    it('adds lore and resets through application actions', () => {
        const form = new CreatureBuilderForm(buildActor())
        const addLoreSkill = vi.fn()
        const addAttack = vi.fn()
        const resetToDefaults = vi.fn()
        // biome-ignore lint/complexity/useLiteralKeys: private property
        form['formUI'] = {
            addLoreSkill,
            addAttack,
            resetToDefaults,
        } as unknown as CreatureBuilderFormUI

        const actions = CreatureBuilderForm.DEFAULT_OPTIONS.actions
        actions.addLore.call(form, {} as PointerEvent, {} as HTMLElement)
        actions.addAttack.call(form, {} as PointerEvent, {} as HTMLElement)
        actions.resetDefaults.call(form, {} as PointerEvent, {} as HTMLElement)

        expect(addLoreSkill).toHaveBeenCalledOnce()
        expect(addAttack).toHaveBeenCalledOnce()
        expect(resetToDefaults).toHaveBeenCalledOnce()
    })

    describe('_canDragDrop', () => {
        it('allows drops', () => {
            const form = new CreatureBuilderForm(buildActor())
            expect((form as any)._canDragDrop('.drop-zone')).toBe(true)
        })
    })

    describe('droppedItems', () => {
        it('starts with empty droppedItems array', () => {
            const form = new CreatureBuilderForm(buildActor())
            expect(form.droppedItems).toEqual([])
        })

        it('clears droppedItems on close', async () => {
            const form = new CreatureBuilderForm(buildActor())
            form.droppedItems.push({ name: 'Test Item', type: 'spell' })
            await form.close()
            expect(form.droppedItems).toEqual([])
        })
    })

    describe('applyDroppedItems', () => {
        it('does nothing when droppedItems is empty', async () => {
            const actor = buildActor()
            const form = new CreatureBuilderForm(actor)
            form.actor = actor as any
            await expect(form.applyDroppedItems()).resolves.toEqual([])
            expect(actor.updateEmbeddedDocuments).not.toHaveBeenCalled()
        })

        it('creates non-spell items without entry ID', async () => {
            const mockCreateEmbedded = vi.fn().mockResolvedValue(undefined)
            const actor = buildActor({
                createEmbeddedDocuments: mockCreateEmbedded,
            })
            const form = new CreatureBuilderForm(actor)
            form.actor = actor as any
            form.droppedItems.push({ name: 'Longsword', type: 'weapon' })
            await form.applyDroppedItems()
            expect(mockCreateEmbedded).toHaveBeenCalledWith('Item', [
                { name: 'Longsword', type: 'weapon' },
            ])
        })

        it('links spells to spellcasting entry when ID is provided', async () => {
            const mockCreateEmbedded = vi.fn().mockResolvedValue(undefined)
            const actor = buildActor({
                createEmbeddedDocuments: mockCreateEmbedded,
            })
            const form = new CreatureBuilderForm(actor)
            form.actor = actor as any
            form.droppedItems.push({
                name: 'Fireball',
                type: 'spell',
                system: { level: { value: 3 } },
            })
            await form.applyDroppedItems('entry-abc')
            expect(mockCreateEmbedded).toHaveBeenCalledWith('Item', [
                {
                    name: 'Fireball',
                    type: 'spell',
                    system: {
                        level: { value: 3 },
                        location: { value: 'entry-abc' },
                    },
                },
            ])
        })

        it('separates spells and non-spells into distinct calls', async () => {
            const mockCreateEmbedded = vi.fn().mockResolvedValue(undefined)
            const actor = buildActor({
                createEmbeddedDocuments: mockCreateEmbedded,
            })
            const form = new CreatureBuilderForm(actor)
            form.actor = actor as any
            form.droppedItems.push(
                { name: 'Fireball', type: 'spell' },
                { name: 'Longsword', type: 'weapon' },
            )
            await form.applyDroppedItems('entry-abc')
            expect(mockCreateEmbedded).toHaveBeenCalledTimes(2)
            expect(mockCreateEmbedded).toHaveBeenCalledWith('Item', [
                { name: 'Longsword', type: 'weapon' },
            ])
            expect(mockCreateEmbedded).toHaveBeenCalledWith('Item', [
                {
                    name: 'Fireball',
                    type: 'spell',
                    system: { location: { value: 'entry-abc' } },
                },
            ])
        })

        it('adds the other items when one cannot be created', async () => {
            const mockCreateEmbedded = vi.fn(
                async (_type: string, data: { name?: string }[]) => {
                    if (data[0]?.name === 'Broken Feat') {
                        throw new Error('invalid item')
                    }
                    return data
                },
            )
            const actor = buildActor({
                createEmbeddedDocuments: mockCreateEmbedded,
            })
            const form = new CreatureBuilderForm(actor)
            form.actor = actor as any
            form.droppedItems.push(
                { name: 'Toughness', type: 'feat' },
                { name: 'Broken Feat', type: 'feat' },
                { name: 'Longsword', type: 'weapon' },
                {
                    name: 'Fireball',
                    type: 'spell',
                    system: { level: { value: 3 } },
                },
            )

            await expect(form.applyDroppedItems('entry-abc')).resolves.toEqual([
                {
                    source: { name: 'Longsword', type: 'weapon' },
                    document: { name: 'Longsword', type: 'weapon' },
                },
            ])

            expect(mockCreateEmbedded).toHaveBeenCalledTimes(4)
            expect(mockCreateEmbedded).toHaveBeenCalledWith('Item', [
                { name: 'Toughness', type: 'feat' },
            ])
            expect(mockCreateEmbedded).toHaveBeenCalledWith('Item', [
                { name: 'Broken Feat', type: 'feat' },
            ])
            expect(mockCreateEmbedded).toHaveBeenCalledWith('Item', [
                { name: 'Longsword', type: 'weapon' },
            ])
            expect(mockCreateEmbedded).toHaveBeenCalledWith('Item', [
                {
                    name: 'Fireball',
                    type: 'spell',
                    system: {
                        level: { value: 3 },
                        location: { value: 'entry-abc' },
                    },
                },
            ])
            expect(globalLog).toHaveBeenCalledWith(
                true,
                'Failed to add item "Broken Feat"',
                expect.any(Error),
            )
        })

        it('skips spells when no spellcasting entry ID is provided', async () => {
            const mockCreateEmbedded = vi.fn().mockResolvedValue(undefined)
            const actor = buildActor({
                createEmbeddedDocuments: mockCreateEmbedded,
            })
            const form = new CreatureBuilderForm(actor)
            form.actor = actor as any
            form.droppedItems.push({ name: 'Fireball', type: 'spell' })
            await form.applyDroppedItems()
            expect(mockCreateEmbedded).not.toHaveBeenCalled()
            expect(globalLog).toHaveBeenCalledWith(
                true,
                'Dropped spells skipped: no spellcasting entry available',
            )
        })

        it('returns the weapon documents that were created', async () => {
            const mockCreateEmbedded = vi.fn(
                async (_type: string, data: { name?: string }[]) => {
                    if (data[0]?.name === 'Empty') return []
                    if (data[0]?.name === 'Single') return { id: 'single' }
                    if (data[0]?.name === 'Missing') return null
                    return [{ id: data[0]?.name }]
                },
            )
            const actor = buildActor({
                createEmbeddedDocuments: mockCreateEmbedded,
            })
            const form = new CreatureBuilderForm(actor)
            form.actor = actor as any
            form.droppedItems.push(
                { name: 'Empty', type: 'weapon' },
                { name: 'Single', type: 'weapon' },
                { name: 'Missing', type: 'weapon' },
                { name: 'Listed', type: 'weapon', _sourceUuid: 'Item.listed' },
                { name: 'Fireball', type: 'spell' },
            )

            const weapons = await form.applyDroppedItems('entry-abc')

            expect(weapons.map((weapon) => weapon.document)).toEqual([
                undefined,
                { id: 'single' },
                undefined,
                { id: 'Listed' },
            ])
            expect(weapons[3].source).toEqual({
                name: 'Listed',
                type: 'weapon',
            })
        })

        it('creates every copy of a weapon that was dropped', async () => {
            const mockCreateEmbedded = vi.fn(
                async (_type: string, data: unknown[]) => data,
            )
            const actor = buildActor({
                createEmbeddedDocuments: mockCreateEmbedded,
            })
            const form = new CreatureBuilderForm(actor)
            form.actor = actor as any
            form.droppedItems.push(
                { name: 'Sickle', type: 'weapon' },
                { name: 'Sickle', type: 'weapon' },
            )

            await form.applyDroppedItems()

            expect(mockCreateEmbedded).toHaveBeenCalledTimes(2)
            expect(mockCreateEmbedded.mock.calls[0][1][0]).toMatchObject({
                name: 'Sickle',
                type: 'weapon',
            })
            expect(mockCreateEmbedded.mock.calls[1][1][0]).toMatchObject({
                name: 'Sickle',
                type: 'weapon',
            })
        })
    })

    describe('weapon attacks', () => {
        const strikeForm = {
            [Statistics.name]: 'Hunter',
            [Statistics.level]: '1',
            [Statistics.strikeBonus]: Options.high,
            [Statistics.strikeDamage]: Options.moderate,
        }
        const weapon = {
            name: 'Longsword',
            type: 'weapon',
            system: {
                damage: { dice: 1, die: 'd8', damageType: 'slashing' },
                traits: { value: ['agile'] },
            },
        }

        const buildUpdate = (
            createEmbeddedDocuments: ReturnType<typeof vi.fn>,
        ) => {
            const originalActor = buildActor()
            const newActor = buildActor({
                deleteEmbeddedDocuments: vi.fn().mockResolvedValue(undefined),
                createEmbeddedDocuments,
            })
            ;(originalActor as any).clone = vi.fn().mockResolvedValue(newActor)
            const form = new CreatureBuilderForm(originalActor)
            vi.spyOn(form, 'applyHitPoints').mockReturnValue({
                'system.attributes.hp.value': 1,
            })
            vi.spyOn(form, 'applySpellcasting').mockResolvedValue(undefined)
            vi.spyOn(form, 'applySkills').mockResolvedValue(undefined)
            vi.spyOn(form, 'applyLoreSkills').mockResolvedValue(undefined)
            return { form, newActor }
        }

        it('does not generate attacks unless the checkbox is on', async () => {
            const form = new CreatureBuilderForm(buildActor())
            form.level = '1'
            await expect(
                form.applyGeneratedWeaponAttacks(strikeForm, [
                    { source: weapon },
                ]),
            ).resolves.toBe(false)
            await expect(
                form.applyGeneratedWeaponAttacks(
                    { ...strikeForm, [GENERATE_ATTACKS_FROM_WEAPONS]: true },
                    [],
                ),
            ).resolves.toBe(false)
            await expect(
                form.applyGeneratedWeaponAttacks(
                    { ...strikeForm, [GENERATE_ATTACKS_FROM_WEAPONS]: true },
                    null,
                ),
            ).resolves.toBe(false)
        })

        it('skips generation when attacks cannot be saved', async () => {
            const form = new CreatureBuilderForm(buildActor())
            form.level = '10'
            await expect(
                form.applyGeneratedWeaponAttacks(
                    { ...strikeForm, [GENERATE_ATTACKS_FROM_WEAPONS]: true },
                    [{ source: weapon }],
                ),
            ).resolves.toBe(false)
        })

        it('uses the weapon die, level, and strength like Generate Attack', async () => {
            const createEmbeddedDocuments = vi.fn().mockResolvedValue([])
            const form = new CreatureBuilderForm(
                buildActor({
                    abilities: { str: { mod: 5 }, dex: { mod: 1 } },
                    system: {
                        abilities: { str: { mod: 5 }, dex: { mod: 1 } },
                    },
                    createEmbeddedDocuments,
                }),
            )
            form.level = '10'
            const sickle = {
                name: 'Sickle',
                type: 'weapon',
                system: {
                    damage: { dice: 1, die: 'd4', damageType: 'slashing' },
                },
            }

            await expect(
                form.applyGeneratedWeaponAttacks(
                    { [GENERATE_ATTACKS_FROM_WEAPONS]: true },
                    [
                        { source: sickle },
                        { source: { ...sickle, name: 'sickle' } },
                    ],
                ),
            ).resolves.toBe(true)

            const attacks = createEmbeddedDocuments.mock.calls.filter(
                (call) => call[1][0]?.type === 'melee',
            )
            expect(attacks).toHaveLength(1)
            expect(attacks[0][1][0].system).toMatchObject({
                bonus: { value: 22 },
                damageRolls: {
                    strikeDamageID: { damage: '3d4+8', damageType: 'slashing' },
                },
            })
        })

        it('creates a weapon strike and the default strike', async () => {
            const weaponDoc = {
                id: 'weapon-1',
                toNPCAttacks: () => [
                    {
                        toObject: () => ({
                            _id: 'temp',
                            name: 'Longsword',
                            type: 'melee',
                            flags: { pf2e: { linkedWeapon: 'weapon-1' } },
                            system: {
                                bonus: { value: 1 },
                                damageRolls: {
                                    base: {
                                        damage: '1d4',
                                        damageType: 'slashing',
                                        category: null,
                                    },
                                    splash: {
                                        damage: '2',
                                        damageType: 'fire',
                                        category: 'splash',
                                    },
                                },
                            },
                        }),
                    },
                ],
            }
            const mockCreate = vi.fn(async (_type: string, data: any[]) => {
                if (data[0]?.type === 'weapon') return [weaponDoc]
                return data
            })
            const { form } = buildUpdate(mockCreate)
            form.droppedItems.push(weapon)
            const strike = vi.spyOn(form, 'applyStrike')

            // biome-ignore lint/complexity/useLiteralKeys: protected method
            await form['_updateObject'](undefined as unknown as Event, {
                ...strikeForm,
                [GENERATE_ATTACKS_FROM_WEAPONS]: true,
            })

            expect(strike).toHaveBeenCalled()
            const attack = mockCreate.mock.calls.find(
                (call) => call[1][0]?.type === 'melee',
            )?.[1][0]
            expect(attack).toMatchObject({
                name: 'Longsword',
                type: 'melee',
                flags: { pf2e: { linkedWeapon: 'weapon-1' } },
                system: {
                    bonus: { value: 1 },
                    damageRolls: {
                        base: {
                            damage: '1d4',
                            damageType: 'slashing',
                        },
                        splash: { damage: '2', category: 'splash' },
                    },
                },
            })
            expect(attack).not.toHaveProperty('_id')
        })

        it('adds the default strike and every added attack when weapons generate attacks', async () => {
            const weaponDoc = {
                id: 'weapon-1',
                toNPCAttacks: () => [
                    {
                        toObject: () => ({
                            name: 'Longsword',
                            type: 'melee',
                            system: {
                                bonus: { value: 1 },
                                damageRolls: {
                                    base: {
                                        damage: '1d8',
                                        damageType: 'slashing',
                                    },
                                },
                            },
                        }),
                    },
                ],
            }
            const mockCreate = vi.fn(async (_type: string, data: any[]) => {
                if (data[0]?.type === 'weapon') return [weaponDoc]
                return data
            })
            const { form } = buildUpdate(mockCreate)
            form.droppedItems.push(weapon)

            // biome-ignore lint/complexity/useLiteralKeys: protected method
            await form['_updateObject'](undefined as unknown as Event, {
                ...strikeForm,
                [GENERATE_ATTACKS_FROM_WEAPONS]: true,
                attackName0: 'Bite',
                attackBonus0: Options.low,
                attackDamage0: Options.moderate,
                attackName1: '  ',
                attackBonus1: Options.extreme,
                attackDamage1: Options.high,
            })

            const weaponAttack = mockCreate.mock.calls.find(
                (call) => call[1][0]?.type === 'melee',
            )?.[1][0]
            expect(weaponAttack.name).toBe('Longsword')
            expect(Item.create.mock.calls.map((call) => call[0].name)).toEqual([
                'loc:PF2EMONSTERMAKER.strike',
                'Bite',
                'loc:PF2EMONSTERMAKER.strike',
            ])
            expect(Item.create.mock.calls[1][0].system.bonus.value).toBe(
                parseInt(
                    statisticValues[Statistics.strikeBonus]['1'][Options.low],
                    10,
                ),
            )
        })

        it('adds the default strike with manual attacks when weapon attacks are generated', async () => {
            const weaponDoc = {
                id: 'weapon-1',
                toNPCAttacks: () => [
                    {
                        toObject: () => ({
                            name: 'Longsword',
                            type: 'melee',
                            system: { bonus: { value: 1 } },
                        }),
                    },
                ],
            }
            const mockCreate = vi.fn(async (_type: string, data: any[]) => {
                if (data[0]?.type === 'weapon') return [weaponDoc]
                return data
            })
            const { form } = buildUpdate(mockCreate)
            form.droppedItems.push(weapon)
            const strike = vi.spyOn(form, 'applyStrike')

            // biome-ignore lint/complexity/useLiteralKeys: protected method
            await form['_updateObject'](undefined as unknown as Event, {
                ...strikeForm,
                [GENERATE_ATTACKS_FROM_WEAPONS]: true,
                attackName0: 'Claw',
                attackBonus0: Options.high,
                attackDamage0: Options.moderate,
            })

            expect(strike).toHaveBeenCalled()
            expect(Item.create.mock.calls.map((call) => call[0].name)).toEqual([
                'loc:PF2EMONSTERMAKER.strike',
                'Claw',
            ])
            expect(
                mockCreate.mock.calls.some(
                    (call) => call[1][0]?.type === 'melee',
                ),
            ).toBe(true)
        })

        it('keeps the generic strike when weapon attacks cannot be created', async () => {
            const mockCreate = vi.fn(async (_type: string, data: any[]) => {
                if (data[0]?.type === 'weapon') {
                    return [
                        {
                            id: data[0].name,
                            toNPCAttacks: () => [
                                {
                                    toObject: () =>
                                        data[0].name === 'Nameless'
                                            ? {
                                                  type: 'melee',
                                                  system: {
                                                      damageRolls: {
                                                          only: {
                                                              damage: '1',
                                                              category:
                                                                  'persistent',
                                                          },
                                                      },
                                                  },
                                              }
                                            : {
                                                  name: 'Longsword',
                                                  type: 'melee',
                                                  system: {
                                                      damageRolls: {
                                                          base: {
                                                              damage: '1d8',
                                                              damageType:
                                                                  'slashing',
                                                              category: null,
                                                          },
                                                      },
                                                  },
                                              },
                                },
                            ],
                        },
                    ]
                }
                throw new Error('rejected attack')
            })
            const { form } = buildUpdate(mockCreate)
            form.droppedItems.push(weapon, { name: 'Nameless', type: 'weapon' })

            // biome-ignore lint/complexity/useLiteralKeys: protected method
            await form['_updateObject'](undefined as unknown as Event, {
                ...strikeForm,
                [GENERATE_ATTACKS_FROM_WEAPONS]: true,
            })

            expect(Item.create).toHaveBeenCalled()
            expect(globalLog).toHaveBeenCalledWith(
                true,
                'Failed to add attack "Longsword"',
                expect.any(Error),
            )
            expect(globalLog).toHaveBeenCalledWith(
                true,
                'Failed to add attack "attack"',
                expect.any(Error),
            )
        })

        it('keeps the generic strike when attack generation is unchecked', async () => {
            const mockCreate = vi.fn().mockResolvedValue([{ id: 'weapon-1' }])
            const { form } = buildUpdate(mockCreate)
            form.droppedItems.push(weapon)

            // biome-ignore lint/complexity/useLiteralKeys: protected method
            await form['_updateObject'](undefined as unknown as Event, {
                ...strikeForm,
                [GENERATE_ATTACKS_FROM_WEAPONS]: false,
            })

            expect(mockCreate).toHaveBeenCalledTimes(1)
            expect(mockCreate.mock.calls[0][1][0].type).toBe('weapon')
            expect(Item.create).toHaveBeenCalled()
        })

        it('still creates a strike when dropped items fail', async () => {
            const { form } = buildUpdate(vi.fn())
            vi.spyOn(form, 'applyDroppedItems').mockRejectedValue(
                new Error('drop failed'),
            )
            const strike = vi.spyOn(form, 'applyStrike')

            // biome-ignore lint/complexity/useLiteralKeys: protected method
            await form['_updateObject'](undefined as unknown as Event, {
                ...strikeForm,
                [GENERATE_ATTACKS_FROM_WEAPONS]: true,
            })

            expect(strike).toHaveBeenCalled()
            expect(globalLog).toHaveBeenCalledWith(
                true,
                'Failed to apply dropped items',
                expect.any(Error),
            )
        })

        it('keeps one strike per weapon identity and still keeps other items', async () => {
            const attack = (name: string) => ({
                toNPCAttacks: () => [
                    {
                        toObject: () => ({
                            name,
                            type: 'melee',
                            system: {},
                        }),
                    },
                ],
            })
            const createEmbeddedDocuments = vi.fn(async () => [{}])
            const form = new CreatureBuilderForm(
                buildActor({
                    system: {
                        abilities: {
                            str: { mod: 'nope' },
                            dex: { mod: Number.NaN },
                        },
                    },
                    createEmbeddedDocuments,
                }),
            )
            form.level = 'nope'

            await expect(
                form.applyGeneratedWeaponAttacks(
                    { [GENERATE_ATTACKS_FROM_WEAPONS]: true },
                    [
                        {
                            source: {
                                type: 'weapon',
                                name: '  ',
                                _sourceUuid: 'Compendium.x',
                            },
                            document: attack('First'),
                        },
                        {
                            source: {
                                type: 'weapon',
                                _sourceUuid: 'Compendium.x',
                            },
                            document: attack('Duplicate'),
                        },
                        {
                            source: {
                                type: 'armor',
                                name: 'Shield',
                                _sourceUuid: 'Compendium.x',
                            },
                            document: attack('Shield'),
                        },
                        {
                            source: { type: 'weapon' },
                            document: attack('Nameless'),
                        },
                    ],
                ),
            ).resolves.toBe(true)
            expect(
                createEmbeddedDocuments.mock.calls.map(
                    (call) => call[1][0].name,
                ),
            ).toEqual(['First', 'Shield', 'Nameless'])
        })
    })

    describe('_onDrop', () => {
        it('ignores drops without valid item data', async () => {
            const form = new CreatureBuilderForm(buildActor())
            const event = {
                dataTransfer: { getData: () => '{}' },
            } as unknown as DragEvent
            await (form as any)._onDrop(event)
            expect(form.droppedItems).toHaveLength(0)
        })

        it('ignores drops with invalid JSON', async () => {
            const form = new CreatureBuilderForm(buildActor())
            const event = {
                dataTransfer: { getData: () => '{not valid json' },
            } as unknown as DragEvent
            await (form as any)._onDrop(event)
            expect(form.droppedItems).toHaveLength(0)
        })

        it('ignores drops with non-Item type', async () => {
            const form = new CreatureBuilderForm(buildActor())
            const event = {
                dataTransfer: {
                    getData: () =>
                        JSON.stringify({
                            type: 'Actor',
                            uuid: 'some-uuid',
                        }),
                },
            } as unknown as DragEvent
            await (form as any)._onDrop(event)
            expect(form.droppedItems).toHaveLength(0)
        })

        it('rejects disallowed item types with notification', async () => {
            const warnSpy = vi.fn()
            vi.stubGlobal('ui', { notifications: { warn: warnSpy } })
            ;(globalThis as any).fromUuid = async () => ({
                type: 'ancestry',
                name: 'Elf',
                toObject: () => ({
                    name: 'Elf',
                    type: 'ancestry',
                    img: '',
                }),
            })

            const form = new CreatureBuilderForm(buildActor())
            const event = {
                dataTransfer: {
                    getData: () =>
                        JSON.stringify({
                            type: 'Item',
                            uuid: 'some-uuid',
                        }),
                },
            } as unknown as DragEvent
            await (form as any)._onDrop(event)
            expect(form.droppedItems).toHaveLength(0)
            expect(warnSpy).toHaveBeenCalled()

            delete (globalThis as any).fromUuid
        })

        it('accepts allowed item types and pushes to droppedItems', async () => {
            const itemData = {
                _id: 'abc123',
                name: 'Fireball',
                type: 'spell',
                img: 'icons/spell.svg',
            }
            ;(globalThis as any).fromUuid = async () => ({
                type: 'spell',
                name: 'Fireball',
                toObject: () => ({ ...itemData }),
            })

            const form = new CreatureBuilderForm(buildActor())
            const event = {
                dataTransfer: {
                    getData: () =>
                        JSON.stringify({
                            type: 'Item',
                            uuid: 'some-uuid',
                        }),
                },
            } as unknown as DragEvent
            await (form as any)._onDrop(event)
            expect(form.droppedItems).toHaveLength(1)
            expect(form.droppedItems[0]).not.toHaveProperty('_id')
            expect(form.droppedItems[0]).toHaveProperty('name', 'Fireball')

            delete (globalThis as any).fromUuid
        })

        it('rejects duplicate action drops with the same uuid', async () => {
            ;(globalThis as any).fromUuid = async () => ({
                type: 'action',
                name: 'Strike',
                toObject: () => ({ name: 'Strike', type: 'action' }),
            })

            const form = new CreatureBuilderForm(buildActor())
            const event = {
                dataTransfer: {
                    getData: () =>
                        JSON.stringify({ type: 'Item', uuid: 'action-1' }),
                },
            } as unknown as DragEvent
            await (form as any)._onDrop(event)
            await (form as any)._onDrop(event)
            expect(form.droppedItems).toHaveLength(1)

            delete (globalThis as any).fromUuid
        })

        it('rejects duplicate spell drops with the same uuid and level', async () => {
            ;(globalThis as any).fromUuid = async () => ({
                type: 'spell',
                name: 'Fireball',
                toObject: () => ({
                    name: 'Fireball',
                    type: 'spell',
                    system: { level: { value: 3 } },
                }),
            })

            const form = new CreatureBuilderForm(buildActor())
            const event = {
                dataTransfer: {
                    getData: () =>
                        JSON.stringify({ type: 'Item', uuid: 'spell-1' }),
                },
            } as unknown as DragEvent
            await (form as any)._onDrop(event)
            await (form as any)._onDrop(event)
            expect(form.droppedItems).toHaveLength(1)

            delete (globalThis as any).fromUuid
        })

        it('allows same spell with different levels', async () => {
            let callCount = 0
            ;(globalThis as any).fromUuid = async () => {
                callCount++
                const level = callCount === 1 ? 3 : 5
                return {
                    type: 'spell',
                    name: 'Heal',
                    toObject: () => ({
                        name: 'Heal',
                        type: 'spell',
                        system: { level: { value: level } },
                    }),
                }
            }

            const form = new CreatureBuilderForm(buildActor())
            const event = {
                dataTransfer: {
                    getData: () =>
                        JSON.stringify({ type: 'Item', uuid: 'spell-heal' }),
                },
            } as unknown as DragEvent
            await (form as any)._onDrop(event)
            await (form as any)._onDrop(event)
            expect(form.droppedItems).toHaveLength(2)

            delete (globalThis as any).fromUuid
        })

        it('allows different items with different uuids', async () => {
            let callCount = 0
            ;(globalThis as any).fromUuid = async () => {
                callCount++
                return {
                    type: 'weapon',
                    name: callCount === 1 ? 'Longsword' : 'Shortbow',
                    toObject: () => ({
                        name: callCount === 1 ? 'Longsword' : 'Shortbow',
                        type: 'weapon',
                    }),
                }
            }

            const form = new CreatureBuilderForm(buildActor())
            const makeEvent = (uuid: string) =>
                ({
                    dataTransfer: {
                        getData: () => JSON.stringify({ type: 'Item', uuid }),
                    },
                }) as unknown as DragEvent
            await (form as any)._onDrop(makeEvent('weapon-1'))
            await (form as any)._onDrop(makeEvent('weapon-2'))
            expect(form.droppedItems).toHaveLength(2)

            delete (globalThis as any).fromUuid
        })

        it('allows duplicate consumables with the same uuid', async () => {
            ;(globalThis as any).fromUuid = async () => ({
                type: 'consumable',
                name: 'Healing Potion',
                toObject: () => ({
                    name: 'Healing Potion',
                    type: 'consumable',
                }),
            })

            const form = new CreatureBuilderForm(buildActor())
            const event = {
                dataTransfer: {
                    getData: () =>
                        JSON.stringify({ type: 'Item', uuid: 'potion-1' }),
                },
            } as unknown as DragEvent
            await (form as any)._onDrop(event)
            await (form as any)._onDrop(event)
            expect(form.droppedItems).toHaveLength(2)

            delete (globalThis as any).fromUuid
        })

        it('allows duplicate equipment with the same uuid', async () => {
            ;(globalThis as any).fromUuid = async () => ({
                type: 'equipment',
                name: 'Torch',
                toObject: () => ({ name: 'Torch', type: 'equipment' }),
            })

            const form = new CreatureBuilderForm(buildActor())
            const event = {
                dataTransfer: {
                    getData: () =>
                        JSON.stringify({ type: 'Item', uuid: 'torch-1' }),
                },
            } as unknown as DragEvent
            await (form as any)._onDrop(event)
            await (form as any)._onDrop(event)
            expect(form.droppedItems).toHaveLength(2)

            delete (globalThis as any).fromUuid
        })

        it('allows a second drop of the same weapon', async () => {
            const warnSpy = vi.fn()
            vi.stubGlobal('ui', { notifications: { warn: warnSpy } })
            ;(globalThis as any).fromUuid = async () => ({
                type: 'weapon',
                name: 'Sickle',
                toObject: () => ({ name: 'Sickle', type: 'weapon' }),
            })

            const form = new CreatureBuilderForm(buildActor())
            const event = {
                dataTransfer: {
                    getData: () =>
                        JSON.stringify({ type: 'Item', uuid: 'sickle-1' }),
                },
            } as unknown as DragEvent
            await (form as any)._onDrop(event)
            await (form as any)._onDrop(event)
            expect(form.droppedItems).toHaveLength(2)
            expect(warnSpy).not.toHaveBeenCalled()

            delete (globalThis as any).fromUuid
        })

        it('rejects duplicate feats with the same uuid', async () => {
            const warnSpy = vi.fn()
            vi.stubGlobal('ui', { notifications: { warn: warnSpy } })
            ;(globalThis as any).fromUuid = async () => ({
                type: 'feat',
                name: 'Toughness',
                toObject: () => ({ name: 'Toughness', type: 'feat' }),
            })

            const form = new CreatureBuilderForm(buildActor())
            const event = {
                dataTransfer: {
                    getData: () =>
                        JSON.stringify({ type: 'Item', uuid: 'feat-1' }),
                },
            } as unknown as DragEvent
            await (form as any)._onDrop(event)
            await (form as any)._onDrop(event)
            expect(form.droppedItems).toHaveLength(1)
            expect(warnSpy).toHaveBeenCalledWith(
                'loc:PF2EMONSTERMAKER.duplicateItemType',
            )

            delete (globalThis as any).fromUuid
        })
    })

    describe('manual value overrides', () => {
        it('uses a typed HP value instead of the tier table', () => {
            const form = new CreatureBuilderForm(buildActor())
            form.level = '1'
            expect(
                form.applyHitPoints({
                    [Statistics.hp]: Options.moderate,
                    'manualOverride.PF2EMONSTERMAKER.hp': '+28',
                }),
            ).toEqual({ 'system.attributes.hp.value': 28 })
        })

        it('falls back to the HP table when the override is not a number', () => {
            const form = new CreatureBuilderForm(buildActor())
            form.level = '1'
            const expected = parseInt(
                statisticValues[Statistics.hp]['1'][Options.moderate],
                10,
            )
            expect(
                form.applyHitPoints({
                    [Statistics.hp]: Options.moderate,
                    'manualOverride.PF2EMONSTERMAKER.hp': 'abc',
                }),
            ).toEqual({ 'system.attributes.hp.value': expected })
        })

        it('writes a typed ability and AC onto the cloned actor', async () => {
            const originalActor = buildActor()
            const newActor = buildActor({
                deleteEmbeddedDocuments: vi.fn().mockResolvedValue(undefined),
            })
            ;(originalActor as any).clone = vi.fn().mockResolvedValue(newActor)
            const form = new CreatureBuilderForm(originalActor)
            vi.spyOn(form, 'applyHitPoints').mockReturnValue({
                'system.attributes.hp.value': 1,
            })
            vi.spyOn(form, 'applyStrike').mockResolvedValue(undefined)
            vi.spyOn(form, 'applySpellcasting').mockResolvedValue(undefined)
            vi.spyOn(form, 'applySkills').mockResolvedValue(undefined)
            vi.spyOn(form, 'applyLoreSkills').mockResolvedValue(undefined)

            // biome-ignore lint/complexity/useLiteralKeys: protected method
            await form['_updateObject'](undefined as unknown as Event, {
                [Statistics.name]: 'Goblin',
                [Statistics.level]: '1',
                [Statistics.str]: Options.moderate,
                'manualOverride.PF2EMONSTERMAKER.str': '7',
                [Statistics.ac]: Options.moderate,
                'manualOverride.PF2EMONSTERMAKER.ac': '+19',
            })

            expect((originalActor as any).clone).toHaveBeenCalledWith(
                expect.objectContaining({
                    'system.abilities.str.mod': 7,
                    'system.attributes.ac.value': 19,
                }),
                { save: true },
            )
        })

        it('uses a typed skill modifier instead of the tier table', async () => {
            const actor = buildActor()
            const form = new CreatureBuilderForm(actor)
            form.level = '1'
            await form.applySkills({
                [Statistics.acrobatics]: Options.moderate,
                'manualOverride.PF2EMONSTERMAKER.acrobatics': '-2',
            })
            expect(actor.update).toHaveBeenCalledWith({
                'system.skills.acrobatics.base': -2,
            })
        })

        it('uses a typed lore modifier instead of the acrobatics tier', async () => {
            const form = new CreatureBuilderForm(buildActor())
            form.level = '1'
            await form.applyLoreSkills({
                loreName0: 'Sailing',
                loreLevel0: Options.moderate,
                'manualOverride.loreLevel0': '+9',
            })
            expect(Item.create.mock.calls[0][0]).toMatchObject({
                name: 'Sailing Lore',
                system: { mod: { value: 9 } },
            })
        })

        it('treats a typed spell box as the DC', async () => {
            const form = new CreatureBuilderForm(buildActor())
            form.level = '1'
            await form.applySpellcasting({
                [Statistics.spellcasting]: Options.moderate,
                'manualOverride.PF2EMONSTERMAKER.spellcasting': '18',
            })
            expect(Item.create.mock.calls[0][0].system.spelldc).toEqual({
                value: 10,
                dc: 18,
            })
        })

        it('uses typed strike numbers instead of the tier formulas', async () => {
            const form = new CreatureBuilderForm(buildActor())
            form.level = '1'
            await form.applyStrike({
                [Statistics.strikeBonus]: Options.high,
                [Statistics.strikeDamage]: Options.moderate,
                'manualOverride.PF2EMONSTERMAKER.strikeBonus': '+11',
                'manualOverride.PF2EMONSTERMAKER.strikeDamage': '2d8-1',
            })
            expect(Item.create.mock.calls[0][0].system).toMatchObject({
                bonus: { value: 11 },
                damageRolls: {
                    strikeDamageID: { damage: '2d8-1' },
                },
            })
        })

        it('keeps the tier for the strike half that was not edited', async () => {
            const form = new CreatureBuilderForm(buildActor())
            form.level = '1'
            await form.applyStrike({
                [Statistics.strikeBonus]: Options.high,
                [Statistics.strikeDamage]: Options.moderate,
                'manualOverride.PF2EMONSTERMAKER.strikeDamage': '3d4',
            })
            const expectedBonus = parseInt(
                statisticValues[Statistics.strikeBonus]['1'][Options.high],
                10,
            )
            expect(Item.create.mock.calls[0][0].system).toMatchObject({
                bonus: { value: expectedBonus },
                damageRolls: {
                    strikeDamageID: { damage: '3d4' },
                },
            })
        })

        it('uses typed values on an extra attack and on a copied attack', async () => {
            const form = new CreatureBuilderForm(buildActor())
            form.level = '1'
            await form.applyManualAttacks({
                attackName0: 'Claw',
                attackBonus0: Options.high,
                attackDamage0: Options.high,
                attackSource0: JSON.stringify({
                    sourceLevel: '1',
                    bonusTier: Options.high,
                    damageTier: Options.high,
                    bonus: 9,
                    item: {
                        type: 'melee',
                        name: 'Claw',
                        system: {
                            bonus: { value: 9 },
                            damageRolls: {
                                claw: {
                                    damage: '1d6+3',
                                    damageType: 'slashing',
                                    category: null,
                                },
                            },
                        },
                    },
                }),
                'manualOverride.attackBonus0': '+1',
                'manualOverride.attackDamage0': '1d4',
                attackName1: 'Bite',
                attackBonus1: Options.moderate,
                attackDamage1: Options.moderate,
                'manualOverride.attackBonus1': '5',
                'manualOverride.attackDamage1': '2d6+4',
            })

            const claw = Item.create.mock.calls[0][0]
            const bite = Item.create.mock.calls[1][0]
            expect(claw.system.bonus.value).toBe(1)
            expect(claw.system.damageRolls.claw.damage).toBe('1d4')
            expect(bite.system).toMatchObject({
                bonus: { value: 5 },
                damageRolls: {
                    strikeDamageID: { damage: '2d6+4' },
                },
            })
        })

        it('adds a primary roll when a copied strike override has none', async () => {
            const form = new CreatureBuilderForm(buildActor())
            form.level = '1'
            await form.applyManualAttacks({
                attackName0: 'Claw',
                attackBonus0: Options.high,
                attackDamage0: Options.high,
                attackSource0: JSON.stringify({
                    sourceLevel: '1',
                    bonusTier: Options.high,
                    damageTier: Options.high,
                    bonus: 9,
                    item: {
                        type: 'melee',
                        name: 'Claw',
                        system: {
                            traits: { value: ['agile'] },
                            bonus: { value: 9 },
                            damageRolls: {
                                persistent: {
                                    damage: '1d6',
                                    damageType: 'fire',
                                    category: 'persistent',
                                },
                            },
                        },
                    },
                }),
                'manualOverride.attackDamage0': '2d6+4',
            })

            const claw = Item.create.mock.calls[0][0]
            expect(claw.system.traits.value).toEqual(['agile'])
            expect(claw.system.damageRolls.persistent.damage).toBe('1d6')
            expect(claw.system.damageRolls.strikeDamageID).toMatchObject({
                damage: '2d6+4',
                damageType: 'fire',
                category: null,
            })
        })

        it('uses bludgeoning when a copied strike has no damage type', async () => {
            const form = new CreatureBuilderForm(buildActor())
            form.level = '1'
            await form.applyManualAttacks({
                attackName0: 'Slam',
                attackBonus0: Options.high,
                attackDamage0: Options.high,
                attackSource0: JSON.stringify({
                    sourceLevel: '1',
                    bonusTier: Options.high,
                    damageTier: Options.high,
                    bonus: 9,
                    item: {
                        type: 'melee',
                        name: 'Slam',
                        system: {
                            bonus: { value: 9 },
                            damageRolls: {
                                empty: null,
                                note: 'text',
                                persistent: {
                                    damage: '1d6',
                                    damageType: '  ',
                                    category: 'persistent',
                                },
                            },
                        },
                    },
                }),
                'manualOverride.attackDamage0': '2d6+4',
            })

            const slam = Item.create.mock.calls[0][0]
            expect(slam.system.damageRolls.strikeDamageID).toMatchObject({
                damage: '2d6+4',
                damageType: 'bludgeoning',
                category: null,
            })
        })
    })
})
