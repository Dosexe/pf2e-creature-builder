import type { ItemData } from '@/model/item'
import { schemaVersionUpdate, withSchemaVersion } from '@/schemaVersion'
import type {
    CasterType as SpellcastingCasterType,
    SpellSlot,
} from '@/spellcasting/model/spellcasting'
import { createSpellCopyStrategy } from '@/spellcasting/SpellCopyStrategies'
import { resolveAndApplySpellList } from '@/spellcasting/SpellListResolver'
import {
    CREATURE_SIZE_FIELD,
    canonicalCreatureSize,
    DEFAULT_CREATURE_SIZE,
} from '@/systems/creatureSizes'
import { getCreatureSystem } from '@/systems/getCreatureSystem'
import { globalLog } from '@/utils'
import CreatureBuilderFormUI, {
    type CreatureBuilderFormConfig,
    capturePreservedControls,
} from './CreatureBuilderFormUI'
import {
    buildSpellcastingEntry,
    buildSpellcastingName,
    detectSpellcasting,
    expandPreparedSlotsPreservingSpells,
    expandSpontaneousSlotsPreservingValues,
    generateSpellSlots,
    parseSpellcastingFormData,
} from './CreatureBuilderSpellcasting'
import {
    type ActorIwr,
    actorHasIwr,
    emptyActorIwr,
    iwrActorUpdate,
    readActorIwr,
} from './iwr'
import {
    actorFields,
    type CasterType,
    DefaultCreatureLevel,
    DefaultCreatureStatistics,
    KeyPrefix,
    Levels,
    type MagicalTradition,
    Options,
    Statistics,
    skillSlug,
} from './Keys'
import {
    displayEditedNumber,
    manualOverrideNumber,
    manualOverrideText,
} from './manualValues'
import {
    movementActorUpdate,
    readActorSenses,
    readActorSpeed,
    type SenseDraft,
    type SpeedChip,
    sensesFromActor,
    speedsFromActor,
} from './movementSenses'
import { RoadMapRegistry } from './roadmaps/RoadMapRegistry'
import {
    detectHPLevel,
    detectStatLevel,
    detectStrikeDamage,
    scaleStrikeBonus,
    scaleStrikeDamage,
    statisticValues,
} from './Values'
import {
    attacksFromWeapon,
    isGenerateAttacksEnabled,
    type NpcAttackContext,
    type WeaponAttackInput,
} from './WeaponAttackGenerator'

type DetectedStatValue = Options | MagicalTradition | CasterType

const ALLOWED_DROP_TYPES = new Set([
    'action',
    'ammo',
    'armor',
    'backpack',
    'condition',
    'consumable',
    'equipment',
    'feat',
    'lore',
    'melee',
    'shield',
    'spell',
    'treasure',
    'weapon',
])

const FORM_TEMPLATE =
    'modules/pf2e-creature-builder/dist/forms/creatureBuilderForm.html'

function firstCreatedDocument(created: unknown): unknown {
    if (Array.isArray(created)) return created[0]
    return created ?? undefined
}

function plainMeleeItem(item: {
    toObject?: () => unknown
    name?: unknown
    img?: unknown
    system?: unknown
    flags?: unknown
    effects?: unknown
}): Record<string, unknown> {
    const fromDocument =
        typeof item.toObject === 'function' ? item.toObject() : undefined
    const raw = (
        fromDocument && typeof fromDocument === 'object' ? fromDocument : item
    ) as {
        name?: unknown
        img?: unknown
        system?: unknown
        flags?: unknown
        effects?: unknown
    }
    const itemSource: Record<string, unknown> = {
        type: 'melee',
        system: raw.system && typeof raw.system === 'object' ? raw.system : {},
    }
    if (typeof raw.name === 'string') itemSource.name = raw.name
    if (typeof raw.img === 'string') itemSource.img = raw.img
    if (raw.flags && typeof raw.flags === 'object') itemSource.flags = raw.flags
    if (Array.isArray(raw.effects)) itemSource.effects = raw.effects
    return JSON.parse(JSON.stringify(itemSource))
}

function primaryDamageRoll(
    system: Record<string, unknown>,
): { damage?: unknown } | undefined {
    const rolls = damageRollRecord(system)
    if (!rolls) return undefined
    for (const roll of Object.values(rolls)) {
        if (!roll || typeof roll !== 'object') continue
        const entry = roll as { damage?: unknown; category?: unknown }
        if (entry.category) continue
        if (typeof entry.damage !== 'string') continue
        return entry
    }
    return undefined
}

function damageRollRecord(
    system: Record<string, unknown>,
): Record<string, unknown> | undefined {
    const rolls = system.damageRolls
    if (!rolls || typeof rolls !== 'object' || Array.isArray(rolls)) {
        return undefined
    }
    return rolls as Record<string, unknown>
}

function damageTypeFrom(rolls: Record<string, unknown>): string {
    for (const value of Object.values(rolls)) {
        if (!value || typeof value !== 'object') continue
        const type = (value as { damageType?: unknown }).damageType
        if (typeof type === 'string' && type.trim() !== '') return type.trim()
    }
    return 'bludgeoning'
}

function weaponIdentity(item: Record<string, unknown>): string {
    const name =
        typeof item.name === 'string' ? item.name.trim().toLowerCase() : ''
    if (name) return `name:${name}`
    const uuid = item._sourceUuid
    if (typeof uuid === 'string' && uuid) return `uuid:${uuid}`
    return ''
}

function dedupeWeaponAttacks(
    weapons: WeaponAttackInput[],
): WeaponAttackInput[] {
    return dedupeByWeaponIdentity(weapons, (weapon) => weapon.source)
}

function dedupeByWeaponIdentity<T>(
    items: T[],
    sourceOf: (item: T) => Record<string, unknown>,
): T[] {
    const seen = new Set<string>()
    const unique: T[] = []
    for (const item of items) {
        const source = sourceOf(item)
        if (source.type !== undefined && source.type !== 'weapon') {
            unique.push(item)
            continue
        }
        const key = weaponIdentity(source)
        if (key && seen.has(key)) continue
        if (key) seen.add(key)
        unique.push(item)
    }
    return unique
}

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api

let helpersRegistered = false

export function roadmapLabel(key: unknown): string {
    if (typeof key !== 'string') {
        return ''
    }

    const prefix = `${KeyPrefix}.custom.`
    if (key.startsWith(prefix)) {
        const raw = key.slice(prefix.length)
        const normalized = raw
            .replace(/[_-]+/g, ' ')
            .replace(/\s+/g, ' ')
            .trim()
        if (!normalized) {
            return key
        }
        return normalized
            .split(' ')
            .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
            .join(' ')
    }

    return game.i18n?.localize(key) ?? key
}

export function registerCreatureBuilderHelpers(): void {
    if (helpersRegistered) return
    helpersRegistered = true
    Handlebars.registerHelper('roadmapLabel', roadmapLabel)
}

const DEFAULT_CREATURE_ARTWORK = 'icons/svg/mystery-man.svg'

type DefaultArtwork = {
    img?: unknown
    texture?: { src?: unknown }
}

function artworkPath(value: unknown): string | undefined {
    if (typeof value !== 'string') return undefined
    const path = value.trim()
    return path === '' ? undefined : path
}

function actorArtworkSource(actor: object): object {
    const document = actor as { toObject?: () => object; type?: string }
    if (typeof document.toObject === 'function') return document.toObject()
    return { type: document.type ?? 'npc' }
}

function defaultCreatureArtwork(actor: object): {
    img: string
    token: string
} {
    const fallback = {
        img: DEFAULT_CREATURE_ARTWORK,
        token: DEFAULT_CREATURE_ARTWORK,
    }
    const implementation = (
        globalThis as {
            Actor?: {
                implementation?: {
                    getDefaultArtwork?: (data: object) => DefaultArtwork
                }
            }
        }
    ).Actor?.implementation
    const getDefaultArtwork = implementation?.getDefaultArtwork
    if (typeof getDefaultArtwork !== 'function') return fallback
    try {
        const artwork = getDefaultArtwork.call(
            implementation,
            actorArtworkSource(actor),
        )
        const img = artworkPath(artwork?.img) ?? DEFAULT_CREATURE_ARTWORK
        const token = artworkPath(artwork?.texture?.src) ?? img
        return { img, token }
    } catch (error) {
        globalLog(true, 'Failed to read default creature artwork', error)
        return fallback
    }
}

function actorImage(actor: object, path: string): string {
    const value = foundry.utils.getProperty(actor, path)
    return typeof value === 'string' ? value.trim() : ''
}

function imageUpdate(value: unknown, fallback: string): string {
    const path = artworkPath(value)
    return path ?? fallback
}

function onAddLore(
    this: CreatureBuilderForm,
    _event: PointerEvent,
    _target: HTMLElement,
) {
    this.addLore()
}

function onAddAttack(
    this: CreatureBuilderForm,
    _event: PointerEvent,
    _target: HTMLElement,
) {
    this.addAttack()
}

function onResetDefaults(
    this: CreatureBuilderForm,
    _event: PointerEvent,
    _target: HTMLElement,
) {
    this.resetDefaults()
}

function onCreatureBuilderSubmit(
    this: CreatureBuilderForm,
    event: Event,
    _form: HTMLFormElement,
    formData: foundry.applications.ux.FormDataExtended,
) {
    const flat = foundry.utils.flattenObject(formData.object)
    return this._updateObject(event, flat)
}

export class CreatureBuilderForm extends HandlebarsApplicationMixin(
    ApplicationV2,
) {
    static override DEFAULT_OPTIONS = {
        id: 'creatureBuilderForm',
        tag: 'form',
        classes: ['creatureBuilderForm', 'creatureBuilderFormModern'],
        window: {
            title: 'PF2EMONSTERMAKER.title',
            icon: 'fas fa-book',
            resizable: true,
        },
        position: {
            width: 575,
            height: 620,
        },
        form: {
            handler: onCreatureBuilderSubmit,
            submitOnChange: false,
            closeOnSubmit: true,
        },
        actions: {
            addLore: onAddLore,
            addAttack: onAddAttack,
            resetDefaults: onResetDefaults,
        },
    }

    static override PARTS = {
        body: {
            template: FORM_TEMPLATE,
            scrollable: ['.form-main'],
        },
    }

    data = DefaultCreatureStatistics
    level = DefaultCreatureLevel
    droppedItems: Record<string, unknown>[] = []
    private actorDocument: Actor
    private readonly useDefaultLevel: boolean
    private formUI: CreatureBuilderFormUI | null = null
    private preservedControls: Record<string, string> | null = null

    constructor(actor: any, options?: { useDefaultLevel?: boolean }) {
        const uniqueId = `creatureBuilderForm-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`
        super({ id: uniqueId })

        this.actorDocument = actor
        this.useDefaultLevel = options?.useDefaultLevel === true
        this.data = getCreatureSystem().creatureStatistics()
    }

    get actor(): Actor {
        return this.actorDocument
    }

    set actor(value: Actor) {
        this.actorDocument = value
    }

    protected _canDragDrop(_selector: string): boolean {
        return true
    }

    protected async _onDrop(event: DragEvent) {
        let data: { type?: string; uuid?: string }
        try {
            data = JSON.parse(event.dataTransfer?.getData('text/plain') ?? '{}')
        } catch {
            return
        }

        if (data.type !== 'Item' || !data.uuid) return

        const item = await (globalThis as any).fromUuid(data.uuid)
        if (!item) return

        const itemType = item.type as string
        if (!ALLOWED_DROP_TYPES.has(itemType)) {
            ui.notifications?.warn?.(
                game.i18n?.localize(`${KeyPrefix}.invalidItemType`) ??
                    'This item type cannot be added',
            )
            return
        }

        const itemData = item.toObject ? item.toObject() : { ...item }
        delete itemData._id

        const uniqueTypes = new Set([
            'spell',
            'action',
            'feat',
            'condition',
            'lore',
        ])
        if (uniqueTypes.has(itemType)) {
            const getSpellLevel = (obj: Record<string, unknown>) =>
                (obj.system as Record<string, unknown> | undefined)?.level as
                    | Record<string, unknown>
                    | undefined
            const spellLevel = getSpellLevel(itemData)?.value
            const isDuplicate = this.droppedItems.some((existing) => {
                if (existing._sourceUuid !== data.uuid) return false
                if (itemType === 'spell') {
                    return getSpellLevel(existing)?.value === spellLevel
                }
                return true
            })
            if (isDuplicate) {
                ui.notifications?.warn?.(
                    game.i18n?.localize(`${KeyPrefix}.duplicateItemType`) ??
                        'This item has already been added',
                )
                return
            }
        }

        itemData._sourceUuid = data.uuid
        this.droppedItems.push(itemData)

        this.formUI?.renderDroppedItem(itemData)
    }

    protected override async _prepareContext(options) {
        const context = await super._prepareContext(options)
        return {
            ...context,
            ...this.getData(),
        }
    }

    /**
     * Read dropdown values before Foundry replaces the form markup.
     */
    protected override async _preRender(context, options) {
        await super._preRender(context, options)
        this.preservedControls = this.captureDropdownValues()
    }

    private captureDropdownValues(): Record<string, string> | null {
        const root = this.element
        if (!root?.querySelectorAll) return null
        return capturePreservedControls(root)
    }

    /**
     * Called after the form is rendered to initialize client-side UI behavior
     */
    protected override async _onRender(context, options) {
        await super._onRender(context, options)
        this.initializeClientUi()
        this.bindItemDrop()
    }

    private initializeClientUi() {
        const actorLevel = this.useDefaultLevel
            ? DefaultCreatureLevel
            : String(
                  foundry.utils.getProperty(
                      this.actor,
                      'system.details.level.value',
                  ) ?? DefaultCreatureLevel,
              )

        const config: CreatureBuilderFormConfig = {
            creatureStatistics: JSON.parse(JSON.stringify(this.data)),
            creatureRoadmaps: RoadMapRegistry.getInstance().getAllRoadmaps(),
            spellLists: getCreatureSystem().spellLists(),
            detectedStats: this.useDefaultLevel ? {} : this.detectActorStats(),
            detectedOverrides: this.useDefaultLevel
                ? {}
                : this.detectActorOverrides(),
            detectedTraits: this.detectTraits(),
            detectedSize: this.detectSize(),
            detectedLoreSkills: this.detectLoreSkills(),
            detectedAttacks: this.detectAttacks(),
            detectedSpeeds: this.detectSpeeds(),
            detectedSenses: this.detectSenses(),
            detectedIwr: this.detectIwr(),
            actorLevel,
            droppedItems: this.droppedItems,
            root: this.element,
            idPrefix: this.fieldIdPrefix(),
            preservedControls: this.preservedControls ?? undefined,
        }

        this.formUI?.destroy()
        this.formUI = new CreatureBuilderFormUI(config)
        this.formUI.initialize()
    }

    addLore(): void {
        this.formUI?.addLoreSkill()
    }

    addAttack(): void {
        this.formUI?.addAttack()
    }

    resetDefaults(): void {
        this.formUI?.resetToDefaults()
    }

    private bindItemDrop() {
        const element = this.element
        if (!element) return

        new foundry.applications.ux.DragDrop({
            dropSelector: '.creature-builder-drop-zone',
            permissions: {
                drop: () => this._canDragDrop('.creature-builder-drop-zone'),
            },
            callbacks: {
                drop: (event) => {
                    void this._onDrop(event)
                },
            },
        }).bind(element)
    }

    /**
     * Clean up when the form is closed
     */
    override async close(
        options?: Parameters<
            foundry.applications.api.ApplicationV2['close']
        >[0],
    ) {
        this.formUI?.destroy()
        this.formUI = null
        this.droppedItems = []
        return super.close(options)
    }

    applyName(formData: object) {
        const name = formData[Statistics.name]
            ? formData[Statistics.name]
            : this.actor.name
        return { name: name, 'prototypeToken.name': name }
    }

    applyImages(formData: object) {
        const images = formData as Record<string, unknown>
        const defaults = defaultCreatureArtwork(this.actor)
        return {
            img: imageUpdate(images.img, defaults.img),
            'prototypeToken.texture.src': imageUpdate(
                images['prototypeToken.texture.src'],
                defaults.token,
            ),
        }
    }

    applySize(formData: object) {
        const size = canonicalCreatureSize(formData[CREATURE_SIZE_FIELD])
        if (!size) return {}
        return { 'system.traits.size.value': size }
    }

    applyTraits(formData: object) {
        const traitsString = formData[`${KeyPrefix}.traits`]
        if (traitsString && traitsString.trim() !== '') {
            const traits = traitsString
                .split(',')
                .map((t: string) => t.trim().toLowerCase())
                .filter((t: string) => t !== '')
            return { 'system.traits.value': traits }
        }
        return {}
    }

    applyLevel() {
        const level = parseInt(this.level, 10)
        return {
            'system.details.level.value': level,
            'system.details.level.base': level,
        }
    }

    applyHitPoints(formData: object) {
        const option = formData[Statistics.hp]
        const override = manualOverrideNumber(formData, Statistics.hp)
        const hitPoints =
            override ??
            parseInt(statisticValues[Statistics.hp][this.level][option], 10)
        return { 'system.attributes.hp.value': hitPoints }
    }

    applyStrike(formData: object) {
        const strike = this.manualStrikeItem(
            game.i18n!.localize(`${KeyPrefix}.strike`),
            formData[Statistics.strikeBonus],
            formData[Statistics.strikeDamage],
            'bludgeoning',
            manualOverrideNumber(formData, Statistics.strikeBonus),
            manualOverrideText(formData, Statistics.strikeDamage),
        )
        if (!strike) return
        return Item.create(strike, { parent: this.actor })
    }

    async applyManualAttacks(formData: object) {
        const ids = Object.keys(formData)
            .filter((key) => key.startsWith('attackName'))
            .map((key) => key.slice('attackName'.length))
            .sort((a, b) => Number(a) - Number(b))

        for (const id of ids) {
            const rawName = formData[`attackName${id}`]
            const name =
                typeof rawName === 'string' && rawName.trim() !== ''
                    ? rawName.trim()
                    : game.i18n!.localize(`${KeyPrefix}.strike`)
            const source = formData[`attackSource${id}`]
            const bonusOverride = manualOverrideNumber(
                formData,
                `attackBonus${id}`,
            )
            const damageOverride = manualOverrideText(
                formData,
                `attackDamage${id}`,
            )
            const copied =
                typeof source === 'string' && source.trim() !== ''
                    ? this.copiedStrikeItem(
                          source,
                          name,
                          formData[`attackBonus${id}`],
                          formData[`attackDamage${id}`],
                          bonusOverride,
                          damageOverride,
                      )
                    : undefined
            const strike =
                copied ??
                this.manualStrikeItem(
                    name,
                    formData[`attackBonus${id}`],
                    formData[`attackDamage${id}`],
                    formData[`attackDamageType${id}`],
                    bonusOverride,
                    damageOverride,
                )
            if (!strike) {
                globalLog(true, `Failed to add attack "${name}"`)
                continue
            }
            try {
                await Item.create(strike, { parent: this.actor })
            } catch (error) {
                globalLog(true, `Failed to add attack "${name}"`, error)
            }
        }
    }

    private copiedStrikeItem(
        sourceJson: string,
        name: string,
        bonusOption: unknown,
        damageOption: unknown,
        bonusOverride?: number,
        damageOverride?: string,
    ): ItemData | undefined {
        if (
            typeof bonusOption !== 'string' ||
            typeof damageOption !== 'string'
        ) {
            return undefined
        }
        let snapshot: {
            sourceLevel?: unknown
            bonusTier?: unknown
            damageTier?: unknown
            bonus?: unknown
            item?: unknown
        }
        try {
            snapshot = JSON.parse(sourceJson)
        } catch {
            return undefined
        }
        if (!snapshot?.item || typeof snapshot.item !== 'object') {
            return undefined
        }

        const item = JSON.parse(JSON.stringify(snapshot.item)) as Record<
            string,
            unknown
        >
        item.name = name
        item.type = 'melee'
        const system =
            item.system &&
            typeof item.system === 'object' &&
            !Array.isArray(item.system)
                ? (item.system as Record<string, unknown>)
                : {}
        item.system = system

        const originalBonus =
            typeof snapshot.bonus === 'number' ? snapshot.bonus : null
        const bonus = scaleStrikeBonus(
            String(snapshot.sourceLevel ?? ''),
            this.level,
            String(snapshot.bonusTier ?? bonusOption),
            bonusOption,
            originalBonus,
        )
        const bonusField =
            system.bonus &&
            typeof system.bonus === 'object' &&
            !Array.isArray(system.bonus)
                ? (system.bonus as Record<string, unknown>)
                : {}
        bonusField.value = bonus
        system.bonus = bonusField

        const roll = primaryDamageRoll(system)
        if (roll && typeof roll.damage === 'string') {
            roll.damage = scaleStrikeDamage(
                String(snapshot.sourceLevel ?? ''),
                this.level,
                String(snapshot.damageTier ?? damageOption),
                damageOption,
                roll.damage,
            )
        }
        if (bonusOverride !== undefined) bonusField.value = bonusOverride
        if (damageOverride) {
            if (roll) {
                roll.damage = damageOverride
            } else {
                const rolls = damageRollRecord(system) ?? {}
                system.damageRolls = rolls
                const key =
                    'strikeDamageID' in rolls
                        ? 'manualStrikeDamage'
                        : 'strikeDamageID'
                rolls[key] = {
                    damage: damageOverride,
                    damageType: damageTypeFrom(rolls),
                    category: null,
                }
            }
        }
        return item as ItemData
    }

    private manualStrikeItem(
        name: string,
        bonusOption: unknown,
        damageOption: unknown,
        damageType: unknown = 'bludgeoning',
        bonusOverride?: number,
        damageOverride?: string,
    ): ItemData | undefined {
        if (
            typeof bonusOption !== 'string' ||
            typeof damageOption !== 'string'
        ) {
            return undefined
        }
        const bonusRaw =
            statisticValues[Statistics.strikeBonus][this.level]?.[bonusOption]
        const strikeDamage =
            statisticValues[Statistics.strikeDamage][this.level]?.[damageOption]
        if (bonusRaw === undefined || strikeDamage === undefined)
            return undefined
        const strikeBonus =
            bonusOverride !== undefined ? bonusOverride : parseInt(bonusRaw, 10)
        if (Number.isNaN(strikeBonus)) return undefined
        const damage = damageOverride ?? strikeDamage
        const resolvedDamageType =
            typeof damageType === 'string' && damageType.trim() !== ''
                ? damageType.trim()
                : 'bludgeoning'
        const strike: ItemData = {
            name,
            type: 'melee',
            system: {
                damageRolls: {
                    strikeDamageID: {
                        damage,
                        damageType: resolvedDamageType,
                        category: null,
                    },
                },
                bonus: {
                    value: strikeBonus,
                },
            },
        }
        return withSchemaVersion(strike)
    }

    async applySpellcasting(formData: object) {
        const spellcastingOption = formData[Statistics.spellcasting]
        const { tradition, casterType, keyAttribute } =
            parseSpellcastingFormData(formData)

        if (spellcastingOption === Options.none) {
            const entryIds = (
                this.actor.items as unknown as { type: string; id: string }[]
            )
                .filter((i) => i.type === 'spellcastingEntry')
                .map((i) => i.id)
            if (entryIds.length > 0) {
                await this.actor.deleteEmbeddedDocuments('Item', entryIds)
            }
            return
        }

        const tableBonus = parseInt(
            statisticValues[Statistics.spellcasting][this.level][
                spellcastingOption
            ],
            10,
        )
        const dcOverride = manualOverrideNumber(
            formData,
            Statistics.spellcasting,
        )
        const spellcastingBonus =
            dcOverride !== undefined ? dcOverride - 8 : tableBonus

        // Clone already has spellcasting entry + spells; we only update or create
        let existingEntry: { type: string; id: string } | null = null
        for (const item of this.actor.items as unknown as Iterable<{
            type: string
            id: string
        }>) {
            if (item.type === 'spellcastingEntry') {
                existingEntry = item
                break
            }
        }

        const resolvedCasterType = (casterType ??
            'innate') as SpellcastingCasterType

        if (existingEntry) {
            const currentSlots = foundry.utils.getProperty(
                existingEntry,
                'system.slots',
            ) as Record<string, SpellSlot> | undefined
            const updatedSlots = (() => {
                if (!currentSlots) {
                    return generateSpellSlots(resolvedCasterType, this.level)
                }
                if (resolvedCasterType === 'prepared') {
                    return expandPreparedSlotsPreservingSpells(
                        currentSlots,
                        this.level,
                    )
                }
                if (resolvedCasterType === 'spontaneous') {
                    return expandSpontaneousSlotsPreservingValues(
                        currentSlots,
                        this.level,
                    )
                }
                // innate: use strategy or generate new slots
                const strategy = createSpellCopyStrategy(
                    resolvedCasterType,
                    this.actor,
                )
                return strategy
                    ? strategy.buildInitialSlots(currentSlots, this.level)
                    : generateSpellSlots(resolvedCasterType, this.level)
            })()
            const spellsLabel = game.i18n!.localize(`${KeyPrefix}.spells`)
            const entryName = buildSpellcastingName(
                tradition,
                resolvedCasterType,
                spellsLabel,
            )
            await (
                this.actor as {
                    updateEmbeddedDocuments: (
                        embeddedName: string,
                        updates: object[],
                    ) => Promise<unknown>
                }
            ).updateEmbeddedDocuments('Item', [
                {
                    _id: existingEntry.id,
                    name: entryName,
                    'system.spelldc.value': spellcastingBonus,
                    'system.spelldc.dc': spellcastingBonus + 8,
                    'system.tradition.value': tradition,
                    'system.prepared.value': casterType,
                    'system.ability.value': keyAttribute,
                    'system.slots': updatedSlots,
                },
            ])

            await this.applySpellListSafely(
                formData,
                existingEntry.id,
                updatedSlots,
                resolvedCasterType,
            )
            return existingEntry
        }

        // New creature: create entry with generated slots only
        const slots = generateSpellSlots(resolvedCasterType, this.level)
        const spellcasting = buildSpellcastingEntry({
            tradition,
            casterType: resolvedCasterType,
            keyAttribute,
            spellcastingBonus,
            level: this.level,
            slots,
        })

        const created = await Item.create(spellcasting, { parent: this.actor })
        if (created?.id) {
            await this.applySpellListSafely(
                formData,
                created.id,
                slots,
                resolvedCasterType,
            )
        }
        return created
    }

    private async applySpellListSafely(
        formData: object,
        spellcastingEntryId: string,
        slots: Record<string, SpellSlot>,
        casterType: string,
    ): Promise<void> {
        try {
            await this.applySpellList(
                formData,
                spellcastingEntryId,
                slots,
                casterType,
            )
        } catch (error) {
            globalLog(true, 'Failed to apply spell list', error)
        }
    }

    async applySpellList(
        formData: object,
        spellcastingEntryId: string,
        slots: Record<string, SpellSlot>,
        casterType: string,
    ) {
        const spellListKey = formData[Statistics.spellList]
        if (!spellListKey || spellListKey === 'none') return

        const spellList = getCreatureSystem().spellLists()[spellListKey]
        if (!spellList) {
            globalLog(true, `Spell list "${spellListKey}" not found`)
            return
        }

        await resolveAndApplySpellList(
            spellList,
            slots,
            spellcastingEntryId,
            casterType,
            this.actor,
            this.level,
        )
    }

    async applySkills(formData: object) {
        for (const skillName of getCreatureSystem().skills()) {
            const option = formData[skillName]
            if (option !== Options.none) {
                const override = manualOverrideNumber(formData, skillName)
                const value =
                    override ??
                    parseInt(statisticValues[skillName][this.level][option], 10)
                const skill = `system.skills.${skillSlug(skillName)}`
                await this.actor.update(
                    foundry.utils.flattenObject({ [skill]: { base: value } }),
                )
            }
        }
    }

    async applyLoreSkills(formData: object) {
        const loreSkills: { name: string; option: string; id: string }[] = []
        for (const key of Object.keys(formData)) {
            if (key.startsWith('loreName')) {
                const id = key.replace('loreName', '')
                const name = formData[`loreName${id}`]
                const levelOption = formData[`loreLevel${id}`]
                if (
                    name &&
                    name.trim() !== '' &&
                    levelOption !== Options.none
                ) {
                    loreSkills.push({
                        name: name.trim(),
                        option: levelOption,
                        id,
                    })
                }
            }
        }

        // Create each lore skill as an item (PF2e stores lore skills as items of type "lore")
        for (const lore of loreSkills) {
            const override = manualOverrideNumber(
                formData,
                `loreLevel${lore.id}`,
            )
            const value =
                override ??
                parseInt(
                    statisticValues[Statistics.acrobatics][this.level][
                        lore.option
                    ],
                    10,
                )
            const loreItem = withSchemaVersion({
                name: `${lore.name} Lore`,
                type: 'lore' as const,
                system: {
                    mod: {
                        value: value,
                    },
                },
            })

            try {
                await Item.create(loreItem, { parent: this.actor })
            } catch (error) {
                globalLog(true, `Failed to add lore "${loreItem.name}"`, error)
            }
        }
    }

    private static stripSourceUuid(
        items: Record<string, unknown>[],
    ): Record<string, unknown>[] {
        return items.map(({ _sourceUuid, ...rest }) => rest)
    }

    async applyDroppedItems(
        spellcastingEntryId?: string,
    ): Promise<WeaponAttackInput[]> {
        if (this.droppedItems.length === 0) return []

        const spells: Record<string, unknown>[] = []
        const nonSpells: Record<string, unknown>[] = []
        for (const item of this.droppedItems) {
            if (item.type === 'spell') {
                spells.push(item)
            } else {
                nonSpells.push(item)
            }
        }

        const createEmbedded = (
            this.actor as {
                createEmbeddedDocuments: (
                    embeddedName: string,
                    data: object[],
                ) => Promise<unknown>
            }
        ).createEmbeddedDocuments.bind(this.actor)

        const weapons: WeaponAttackInput[] = []
        const createEach = async (items: Record<string, unknown>[]) => {
            for (const item of items) {
                try {
                    const created = await createEmbedded('Item', [
                        withSchemaVersion(item),
                    ])
                    if (item.type === 'weapon') {
                        weapons.push({
                            source: item,
                            document: firstCreatedDocument(created),
                        })
                    }
                } catch (error) {
                    globalLog(
                        true,
                        `Failed to add item "${String(item.name ?? item.type ?? 'item')}"`,
                        error,
                    )
                }
            }
        }

        if (nonSpells.length > 0) {
            await createEach(CreatureBuilderForm.stripSourceUuid(nonSpells))
        }

        if (spells.length > 0 && spellcastingEntryId) {
            const linkedSpells = CreatureBuilderForm.stripSourceUuid(
                spells,
            ).map((spell) => ({
                ...spell,
                system: {
                    ...(spell.system as Record<string, unknown> | undefined),
                    location: { value: spellcastingEntryId },
                },
            }))
            await createEach(linkedSpells)
        } else if (spells.length > 0) {
            globalLog(
                true,
                'Dropped spells skipped: no spellcasting entry available',
            )
        }

        return weapons
    }

    /**
     * Create NPC strikes for dropped weapons with PF2E's Generate Attack values.
     */
    async applyGeneratedWeaponAttacks(
        formData: object,
        weapons?: WeaponAttackInput[] | null,
    ): Promise<boolean> {
        if (!isGenerateAttacksEnabled(formData) || !weapons?.length) {
            return false
        }

        const createEmbedded = (
            this.actor as {
                createEmbeddedDocuments?: (
                    embeddedName: string,
                    data: object[],
                ) => Promise<unknown>
            }
        ).createEmbeddedDocuments?.bind(this.actor)
        if (!createEmbedded) return false

        const context = this.npcAttackContext()
        let createdAny = false
        for (const weapon of dedupeWeaponAttacks(weapons)) {
            for (const attack of attacksFromWeapon(weapon, context)) {
                try {
                    await createEmbedded('Item', [withSchemaVersion(attack)])
                    createdAny = true
                } catch (error) {
                    globalLog(
                        true,
                        `Failed to add attack "${String(attack.name ?? 'attack')}"`,
                        error,
                    )
                }
            }
        }
        return createdAny
    }

    private npcAttackContext(): NpcAttackContext {
        return {
            level: Number.parseInt(this.level, 10) || 0,
            strength: this.abilityMod('str'),
            dexterity: this.abilityMod('dex'),
        }
    }

    private abilityMod(ability: 'str' | 'dex'): number {
        const prepared = (
            this.actor as { abilities?: Record<string, { mod?: unknown }> }
        ).abilities?.[ability]?.mod
        if (typeof prepared === 'number' && Number.isFinite(prepared)) {
            return prepared
        }
        const stored = foundry.utils.getProperty(
            this.actor,
            `system.abilities.${ability}.mod`,
        )
        const value = Number(stored)
        return Number.isFinite(value) ? value : 0
    }

    private async applyItemsAndStrikes(
        formData: object,
        spellcastingEntryId: string | undefined,
        keepExistingAttacks: boolean,
    ) {
        try {
            const weapons = await this.applyDroppedItems(spellcastingEntryId)
            await this.applyGeneratedWeaponAttacks(formData, weapons)
        } catch (error) {
            globalLog(true, 'Failed to apply dropped items', error)
        }
        if (!keepExistingAttacks) await this.applyStrike(formData)
        await this.applyManualAttacks(formData)
    }

    protected async _updateObject(_event: Event, formData?: object) {
        if (formData) {
            const formLevel = String(formData[Statistics.level])
            this.level = Levels.includes(formLevel)
                ? formLevel
                : DefaultCreatureLevel
            globalLog(false, 'Form data:', formData)

            const updateData: Record<string, unknown> = {}
            for (const key of Object.keys(formData)) {
                if (actorFields[key]) {
                    const actorField = actorFields[key]
                    const override = manualOverrideNumber(formData, key)
                    if (override !== undefined) {
                        updateData[actorField] = override
                    } else {
                        const option = formData[key]
                        if (
                            statisticValues[key]?.[this.level]?.[option] !==
                            undefined
                        ) {
                            const value = getCreatureSystem().numericValue(
                                key,
                                this.level,
                                option,
                            )
                            if (value !== undefined)
                                updateData[actorField] = value
                        }
                    }
                }
            }
            Object.assign(updateData, this.applyName(formData))
            Object.assign(updateData, this.applyImages(formData))
            Object.assign(updateData, this.applyLevel())
            Object.assign(updateData, this.applySize(formData))
            Object.assign(updateData, this.applyTraits(formData))
            Object.assign(updateData, this.applyHitPoints(formData))
            Object.assign(updateData, this.applyMovementAndSenses(formData))
            Object.assign(updateData, this.applyIwr(formData))
            Object.assign(updateData, schemaVersionUpdate(this.actor))

            // Clone original actor with overrides (copies all data + items; save to world)
            const newActor: Actor | undefined = await this.actor.clone(
                updateData as any,
                { save: true },
            )
            if (!newActor) {
                globalLog(true, 'Failed to clone actor')
                return
            }

            const keepCopiedAttacks = this.hasCopiedAttacks()
            const originalActor = this.actor
            this.actor = newActor

            // The form list recreates copied strikes. Lore is rebuilt from the form.
            const toDelete: string[] = []
            for (const item of newActor.items ?? []) {
                if (
                    item.id &&
                    (item.type === 'melee' || item.type === 'lore')
                ) {
                    toDelete.push(item.id)
                }
            }
            if (toDelete.length > 0) {
                await newActor.deleteEmbeddedDocuments('Item', toDelete)
            }

            let spellcastingEntry: unknown
            try {
                spellcastingEntry = await this.applySpellcasting(formData)
            } catch (error) {
                globalLog(true, 'Failed to apply spellcasting', error)
            }
            const spellcastingEntryId =
                (spellcastingEntry as { id?: string } | undefined)?.id ??
                undefined

            await Promise.allSettled([
                this.applyItemsAndStrikes(
                    formData,
                    spellcastingEntryId,
                    keepCopiedAttacks,
                ),
                this.applySkills(formData),
                this.applyLoreSkills(formData),
            ])
            this.actor = originalActor
            ;(newActor as Actor).sheet?.render(true)
        }
    }

    /** Creature level used for stat detection: the actor's level, if the tables have it. */
    private detectionLevel(): string {
        const actorLevel = String(
            foundry.utils.getProperty(
                this.actor,
                'system.details.level.value',
            ) ?? DefaultCreatureLevel,
        )
        return Levels.includes(actorLevel) ? actorLevel : DefaultCreatureLevel
    }

    /**
     * Numbers the actor actually has for each table statistic, keyed by statistic.
     * A statistic the actor leaves unset is left out.
     */
    private actorStatValues(): Partial<Record<Statistics, number>> {
        const values: Partial<Record<Statistics, number>> = {}
        const read = (path: string): number | undefined => {
            const value = foundry.utils.getProperty(this.actor, path)
            return value === undefined || value === null
                ? undefined
                : Number(value)
        }

        const abilityStats = [
            Statistics.str,
            Statistics.dex,
            Statistics.con,
            Statistics.int,
            Statistics.wis,
            Statistics.cha,
        ]
        for (const stat of abilityStats) {
            const value = read(actorFields[stat])
            if (value !== undefined) values[stat] = value
        }

        const hp = read('system.attributes.hp.max')
        if (hp !== undefined && hp > 0) values[Statistics.hp] = hp

        const perception = read('system.perception.mod')
        if (perception !== undefined) values[Statistics.per] = perception

        const ac = read('system.attributes.ac.value')
        if (ac !== undefined && ac > 0) values[Statistics.ac] = ac

        const saveStats = [
            { stat: Statistics.fort, path: 'system.saves.fortitude.value' },
            { stat: Statistics.ref, path: 'system.saves.reflex.value' },
            { stat: Statistics.wil, path: 'system.saves.will.value' },
        ]
        for (const save of saveStats) {
            const value = read(save.path)
            if (value !== undefined) values[save.stat] = value
        }

        for (const skillStat of getCreatureSystem().skills()) {
            const skillValue = this.authoredSkillModifier(skillSlug(skillStat))
            if (skillValue !== undefined && skillValue > 0) {
                values[skillStat] = skillValue
            }
        }

        return values
    }

    /** Closest creature-building tier for one of the actor's statistics. */
    private detectTier(
        stat: Statistics,
        level: string,
        value: number,
    ): Options {
        if (stat === Statistics.hp) return detectHPLevel(level, value)
        if (
            stat === Statistics.fort ||
            stat === Statistics.ref ||
            stat === Statistics.wil
        ) {
            // Saves use the same scale as perception
            return detectStatLevel(Statistics.per, level, value)
        }
        return detectStatLevel(stat, level, value)
    }

    detectActorStats(): Record<string, DetectedStatValue> {
        const detected: Record<string, DetectedStatValue> = {}
        const clampedLevel = this.detectionLevel()

        for (const [stat, value] of Object.entries(this.actorStatValues())) {
            detected[stat] = this.detectTier(
                stat as Statistics,
                clampedLevel,
                value,
            )
        }

        // Detect Spellcasting (check if actor has any spellcasting entries)
        const items = this.actor.items
        if (items) {
            const spellcastingData = detectSpellcasting(items, clampedLevel)
            if (spellcastingData.spellcastingLevel) {
                detected[Statistics.spellcasting] =
                    spellcastingData.spellcastingLevel
            }
            if (spellcastingData.tradition) {
                detected[Statistics.spellcastingTradition] =
                    spellcastingData.tradition
            }
            if (spellcastingData.casterType) {
                detected[Statistics.spellcastingType] =
                    spellcastingData.casterType
            }
        }

        return detected
    }

    /**
     * Exact values for the actor's statistics that fall between table tiers.
     * Each one is keyed by statistic and formatted as a manual override,
     * so the form keeps a +2 instead of snapping it to the closest tier.
     * A value that equals its tier's table value is left out.
     * A creature whose level is not in the tables has none.
     */
    detectActorOverrides(): Record<string, string> {
        const overrides: Record<string, string> = {}
        const level = this.detectionLevel()
        // Outside the tables there is no tier to compare against.
        const actorLevel = String(
            foundry.utils.getProperty(this.actor, 'system.details.level.value'),
        )
        if (actorLevel !== level) return overrides
        const system = getCreatureSystem()

        for (const [key, value] of Object.entries(this.actorStatValues())) {
            const stat = key as Statistics
            if (!Number.isInteger(value)) continue
            const tier = this.detectTier(stat, level, value)
            if (system.numericValue(stat, level, tier) === value) continue
            const display = displayEditedNumber(stat, String(value))
            if (display !== undefined) overrides[stat] = display
        }

        return overrides
    }

    /**
     * Modifier the creature actually has for this skill.
     * Starfinder prepares every skill and fills a missing base with the ability
     * modifier, then hides those skills. Only source entries are real skills.
     * A null source base still counts: it defers to that ability modifier.
     */
    private authoredSkillModifier(skillKey: string): number | undefined {
        const sourceSkills = (
            this.actor as {
                _source?: {
                    system?: {
                        skills?: Record<string, { base?: number | null }>
                    }
                }
            }
        )._source?.system?.skills

        if (sourceSkills) {
            if (!(skillKey in sourceSkills)) return undefined
            const sourceBase = sourceSkills[skillKey]?.base
            if (typeof sourceBase === 'number') return sourceBase
        }

        const prepared =
            foundry.utils.getProperty(
                this.actor,
                `system.skills.${skillKey}.base`,
            ) ??
            foundry.utils.getProperty(
                this.actor,
                `system.skills.${skillKey}.value`,
            )
        if (prepared === undefined || prepared === null) return undefined
        const value = Number(prepared)
        return Number.isNaN(value) ? undefined : value
    }

    private hasCopiedAttacks(): boolean {
        if (this.useDefaultLevel) return false
        for (const item of this.actor.items ?? []) {
            if (item.type === 'melee') return true
        }
        return false
    }

    detectAttacks(): {
        name: string
        bonus: Options
        damage: Options
        damageType: string
        source: string
    }[] {
        if (this.useDefaultLevel) return []
        const actorLevel = String(
            foundry.utils.getProperty(
                this.actor,
                'system.details.level.value',
            ) ?? DefaultCreatureLevel,
        )
        const level = Levels.includes(actorLevel)
            ? actorLevel
            : DefaultCreatureLevel
        const attacks: {
            name: string
            bonus: Options
            damage: Options
            damageType: string
            source: string
        }[] = []
        for (const item of this.actor.items ?? []) {
            if (item.type !== 'melee') continue
            const rawName =
                typeof item.name === 'string' ? item.name.trim() : ''
            const name = rawName || game.i18n!.localize(`${KeyPrefix}.strike`)
            const bonusValue = Number(
                foundry.utils.getProperty(item, 'system.bonus.value'),
            )
            const bonus = Number.isFinite(bonusValue)
                ? detectStatLevel(Statistics.strikeBonus, level, bonusValue)
                : Options.moderate
            const rolls = foundry.utils.getProperty(
                item,
                'system.damageRolls',
            ) as
                | Record<
                      string,
                      {
                          damage?: unknown
                          damageType?: unknown
                          category?: unknown
                      }
                  >
                | undefined
            let formula = ''
            let damageType = 'bludgeoning'
            for (const roll of Object.values(rolls ?? {})) {
                if (!roll || roll.category || typeof roll.damage !== 'string') {
                    continue
                }
                formula = roll.damage
                if (
                    typeof roll.damageType === 'string' &&
                    roll.damageType.trim() !== ''
                ) {
                    damageType = roll.damageType.trim()
                }
                break
            }
            const damage = formula
                ? detectStrikeDamage(level, formula)
                : Options.moderate
            attacks.push({
                name,
                bonus,
                damage,
                damageType,
                source: JSON.stringify({
                    sourceLevel: level,
                    bonusTier: bonus,
                    damageTier: damage,
                    bonus: Number.isFinite(bonusValue) ? bonusValue : null,
                    item: plainMeleeItem(item),
                }),
            })
        }
        return attacks
    }

    detectSpeeds(): SpeedChip[] {
        if (this.useDefaultLevel) return speedsFromActor(undefined)
        return speedsFromActor(readActorSpeed(this.actor))
    }

    detectSenses(): SenseDraft[] {
        if (this.useDefaultLevel) return []
        return sensesFromActor(readActorSenses(this.actor))
    }

    applyMovementAndSenses(formData: object): Record<string, unknown> {
        return movementActorUpdate(formData) ?? {}
    }

    detectIwr(): ActorIwr {
        if (this.useDefaultLevel) return emptyActorIwr()
        return readActorIwr(this.actor)
    }

    applyIwr(formData: object): Record<string, unknown> {
        return iwrActorUpdate(formData) ?? {}
    }

    detectSize(): string {
        if (this.useDefaultLevel) return DEFAULT_CREATURE_SIZE
        const size = foundry.utils.getProperty(
            this.actor,
            'system.traits.size.value',
        )
        return canonicalCreatureSize(size) ?? DEFAULT_CREATURE_SIZE
    }

    detectTraits(): string[] {
        const traits = foundry.utils.getProperty(
            this.actor,
            'system.traits.value',
        )
        if (Array.isArray(traits)) {
            return traits
        }
        return []
    }

    detectLoreSkills(): { name: string; level: Options }[] {
        const loreSkills: { name: string; level: Options }[] = []
        const actorLevel = String(
            foundry.utils.getProperty(
                this.actor,
                'system.details.level.value',
            ) ?? 1,
        )
        const clampedLevel = Levels.includes(actorLevel) ? actorLevel : '1'

        // In PF2e, Lore skills are stored as items with type "lore"
        const items = this.actor.items
        if (items) {
            for (const item of items) {
                if (item.type === 'lore') {
                    const loreName =
                        item.name
                            ?.replace(' Lore', '')
                            .replace(/ \(.*\)$/, '') || 'Unknown'
                    const modValue = Number(
                        foundry.utils.getProperty(item, 'system.mod.value'),
                    )
                    if (Number.isFinite(modValue) && modValue > 0) {
                        const level = detectStatLevel(
                            Statistics.acrobatics,
                            clampedLevel,
                            Number(modValue),
                        )
                        loreSkills.push({ name: loreName, level })
                    }
                }
            }
        }
        return loreSkills
    }

    private fieldIdPrefix(): string {
        return `${this.id}-`
    }

    private creatureImageContext() {
        const defaults = defaultCreatureArtwork(this.actor)
        const img = actorImage(this.actor, 'img') || defaults.img
        const token = actorImage(this.actor, 'prototypeToken.texture.src')
        return {
            img,
            tokenImg: token || img,
            defaultImg: defaults.img,
            defaultTokenImg: defaults.token,
        }
    }

    getData() {
        const detectedStats = this.detectActorStats()
        const detectedTraits = this.detectTraits()
        const detectedLoreSkills = this.detectLoreSkills()
        const actorLevel = this.useDefaultLevel
            ? DefaultCreatureLevel
            : String(
                  foundry.utils.getProperty(
                      this.actor,
                      'system.details.level.value',
                  ) ?? DefaultCreatureLevel,
              )

        const spellLists = getCreatureSystem().spellLists()
        const images = this.creatureImageContext()

        return {
            CreatureStatistics: JSON.parse(JSON.stringify(this.data)),
            Levels: Levels,
            RoadMaps: RoadMapRegistry.getInstance().getAllRoadmaps(),
            SpellLists: Object.keys(spellLists).length > 0 ? spellLists : null,
            name: this.actor.name,
            img: images.img,
            tokenImg: images.tokenImg,
            defaultImg: images.defaultImg,
            defaultTokenImg: images.defaultTokenImg,
            detectedStats: detectedStats,
            detectedTraits: detectedTraits,
            detectedSize: this.detectSize(),
            Sizes: getCreatureSystem().sizes(),
            detectedLoreSkills: detectedLoreSkills,
            actorLevel: actorLevel,
            fieldId: this.fieldIdPrefix(),
            iwrOpen: !this.useDefaultLevel && actorHasIwr(this.actor),
        }
    }
}
