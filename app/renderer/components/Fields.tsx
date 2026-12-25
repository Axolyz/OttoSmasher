import { useComposedText } from "./composition";
// 输入件：开关、数字输入、文字输入、选择框（React Aria）。
import { Check, ChevronDown, Minus, Plus } from "lucide-react";
import {
  Button as RacButton,
  ComboBox,
  ComboBoxStateContext,
  Group,
  Header,
  ListBoxSection,
  Input,
  ListBox,
  ListBoxItem,
  NumberField as RacNumberField,
  Popover,
  Select as RacSelect,
  SelectValue,
  Switch as RacSwitch,
  TextArea as RacTextArea,
  TextField as RacTextField,
} from "react-aria-components";
import { type Ref, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { clock, parseClock } from "../format";
import s from "./Fields.module.css";

export function Switch(props: { isSelected: boolean; onChange: (v: boolean) => void; label: string; isDisabled?: boolean }) {
  return (
    <RacSwitch isSelected={props.isSelected} onChange={props.onChange} isDisabled={props.isDisabled} className={s.switch} aria-label={props.label}>
      <span className={s.track}>
        <span className={s.thumb} />
      </span>
    </RacSwitch>
  );
}

export function NumberField(props: {
  value: number;
  onChange: (v: number) => void;
  label: string;
  minValue?: number;
  maxValue?: number;
  step?: number;
  isDisabled?: boolean;
}) {
  return (
    <RacNumberField
      value={props.value}
      onChange={(v) => {
        if (!Number.isNaN(v)) props.onChange(v);
      }}
      minValue={props.minValue}
      maxValue={props.maxValue}
      step={props.step}
      isDisabled={props.isDisabled}
      aria-label={props.label}
      formatOptions={{ useGrouping: false, maximumFractionDigits: 3 }}
      className={s.number}
    >
      <Group className={s.numberGroup}>
        <RacButton slot="decrement" className={s.stepBtn}>
          <Minus size={12} />
        </RacButton>
        <Input className={`${s.numberInput} num`} />
        <RacButton slot="increment" className={s.stepBtn}>
          <Plus size={12} />
        </RacButton>
      </Group>
    </RacNumberField>
  );
}

/** Decimal draft. Enter commits via blur, Escape cancels that same blur synchronously. */
export function DecimalField(props: {
  value: string;
  onChange: (value: string) => void;
  onCommit: () => void;
  onCancel: () => void;
  label: string;
  placeholder?: string;
  isDisabled?: boolean;
  testId?: string;
}) {
  const ime = useComposedText(props.value, props.onChange);
  const cancelling = useRef(false);
  return <input className="num" inputMode="decimal" aria-label={props.label} placeholder={props.placeholder}
    disabled={props.isDisabled} data-testid={props.testId} value={ime.value}
    {...ime.events} onChange={e => ime.change(e.currentTarget.value)}
    onBlur={() => { if (!cancelling.current) props.onCommit(); }}
    onKeyDown={e => {
      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
      if (e.key !== "Escape" && e.key !== "Enter") return;
      e.preventDefault();
      cancelling.current = e.key === "Escape";
      if (cancelling.current) props.onCancel();
      e.currentTarget.blur();
      cancelling.current = false;
    }} />;
}

export function TextField(props: {
  value: string;
  onChange: (v: string) => void;
  label: string;
  placeholder?: string;
  mono?: boolean;
  invalid?: boolean;
  isDisabled?: boolean;
  testId?: string;
  /** 回车（``shift`` = 同时按着 Shift） */
  onSubmit?: (m: { shift: boolean }) => void;
  /** Esc */
  onEscape?: () => void;
  autoFocus?: boolean;
}) {
  const ime = useComposedText(props.value, props.onChange);
  return (
    <RacTextField
      value={ime.value}
      onChange={ime.change}
      autoFocus={props.autoFocus}
      onKeyDown={
        props.onSubmit || props.onEscape
          ? (e) => {
              if (e.key === "Enter" && props.onSubmit) {
                e.preventDefault();
                props.onSubmit({ shift: e.shiftKey });
              } else if (e.key === "Escape" && props.onEscape) {
                e.preventDefault();
                props.onEscape();
              } else e.continuePropagation(); // 自己不处理的键继续往外传：比如弹窗要收到 Esc 才能关
            }
          : undefined
      }
      aria-label={props.label}
      isDisabled={props.isDisabled}
      isInvalid={props.invalid}
      className={s.text}
    >
      <Input
        {...ime.events}
        className={`${s.textInput} ${props.mono ? "mono" : ""}`}
        placeholder={props.placeholder}
        spellCheck={false}
        autoComplete="off"
        data-testid={props.testId}
      />
    </RacTextField>
  );
}

export interface Option {
  id: string;
  label: string;
  /** 分组标题：同组的选项排在一个带标题的小节里，没有分组的排在最前面 */
  group?: string;
}

function item(o: Option) {
  return (
    <ListBoxItem key={o.id} id={o.id} className={s.option} textValue={o.label}>
      {({ isSelected }) => (
        <>
          <span>{o.label}</span>
          {isSelected ? <Check size={13} /> : null}
        </>
      )}
    </ListBoxItem>
  );
}

export function Select(props: {
  value: string;
  onChange: (v: string) => void;
  options: Option[];
  label: string;
  isDisabled?: boolean;
  prefix?: string;
  testId?: string;
}) {
  return (
    <RacSelect
      selectedKey={props.value}
      onSelectionChange={(k) => props.onChange(String(k))}
      isDisabled={props.isDisabled}
      aria-label={props.label}
      className={s.select}
      data-testid={props.testId}
    >
      <RacButton className={s.selectBtn}>
        {props.prefix ? <span className={s.selectPrefix}>{props.prefix}</span> : null}
        <SelectValue className={s.selectValue} />
        <ChevronDown size={14} />
      </RacButton>
      <Popover className={`${s.popover} ${s.selectPopover}`} offset={4}>
        <ListBox className={s.listbox}>
          {props.options.filter((o) => !o.group).map(item)}
          {[...new Set(props.options.filter((o) => o.group).map((o) => o.group!))].map((g) => (
            <ListBoxSection key={g} className={s.section}>
              <Header className={s.sectionHead}>{g}</Header>
              {props.options.filter((o) => o.group === g).map(item)}
            </ListBoxSection>
          ))}
        </ListBox>
      </Popover>
    </RacSelect>
  );
}

/**
 * 时间输入（选区起止的精确输入，UI_PLAN §3 动作条）：显示 `M:SS.mmm`；Enter / 失焦提交，Esc 还原。
 * 解析不了或 onCommit 拒绝（返回 false，例如越界、起点不在终点之前）时标红并还原为原值。
 */
export function TimeField(props: { value: number | null; onCommit: (v: number) => boolean; label: string; isDisabled?: boolean; testId?: string }) {
  const shown = props.value == null ? "" : clock(props.value);
  const [text, setText] = useState(shown);
  const [bad, setBad] = useState(false);
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    if (!editing) setText(shown);
  }, [shown, editing]);
  const commit = () => {
    setEditing(false);
    if (text === shown) return setBad(false);
    const v = parseClock(text);
    const ok = v != null && props.onCommit(v);
    setBad(!ok);
    if (!ok) setText(shown);
  };
  return (
    <RacTextField
      value={text}
      onChange={(v) => {
        setEditing(true);
        setText(v);
      }}
      aria-label={props.label}
      isDisabled={props.isDisabled}
      isInvalid={bad}
      className={s.time}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") commit();
        else if (e.key === "Escape" && editing) {
          e.stopPropagation();
          setEditing(false);
          setBad(false);
          setText(shown);
        } else e.continuePropagation();
      }}
    >
      <Input className={`${s.timeInput} num mono`} spellCheck={false} autoComplete="off" placeholder="—" data-testid={props.testId} />
    </RacTextField>
  );
}

/** 多行文字输入（试算框、对齐文本、备注）：Enter 换行；lang 用于日文字形。
 * ``tabInserts``：Tab 插入制表符而不是移走焦点（UI_PLAN §7：对齐文本、辞典、精确时间文本）；Shift+Tab 仍然移走焦点。 */
export function TextArea(props: {
  value: string;
  onChange: (v: string) => void;
  label: string;
  rows?: number;
  lang?: string;
  mono?: boolean;
  testId?: string;
  placeholder?: string;
  tabInserts?: boolean;
  invalid?: boolean;
  /** 失焦（备注“失焦保存”，07 §7.8） */
  onBlur?: () => void;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  // 插入制表符后的光标位置：受控值更新提交后立即放回（不能等下一帧，否则紧接着的输入会落到末尾）
  const caret = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (caret.current !== null && ref.current) {
      ref.current.setSelectionRange(caret.current, caret.current);
      caret.current = null;
    }
  }, [props.value]);
  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (!props.tabInserts || e.key !== "Tab" || e.shiftKey || e.altKey || e.metaKey || e.ctrlKey) return;
    e.preventDefault();
    const el = e.currentTarget;
    const a = el.selectionStart;
    const b = el.selectionEnd;
    caret.current = a + 1;
    props.onChange(props.value.slice(0, a) + "\t" + props.value.slice(b));
  };
  const ime = useComposedText(props.value, props.onChange);
  return (
    <RacTextField value={ime.value} onChange={ime.change} aria-label={props.label} isInvalid={props.invalid} className={s.text}>
      <RacTextArea
        {...ime.events}
        ref={ref}
        className={`${s.textInput} ${s.textArea} ${props.mono ? "mono" : ""}`}
        rows={props.rows ?? 2}
        lang={props.lang}
        spellCheck={false}
        placeholder={props.placeholder}
        onKeyDown={onKeyDown}
        onBlur={props.onBlur}
        data-testid={props.testId}
      />
    </RacTextField>
  );
}

/** 可留空的数字（检索条件：留空 = 不限）。输入时就地校验：不是数字或越界标红，不提交；只在合法时回调。 */
export function OptionalNumber(props: {
  value: number | null;
  onChange: (v: number | null) => void;
  /** 配对滑杆等必填项允许暂时清空，离开输入框时重新显示实际值。 */
  required?: boolean;
  label: string;
  placeholder?: string;
  min?: number;
  max?: number;
  testId?: string;
  width?: number;
}) {
  const [draft, setDraft] = useState(props.value == null ? "" : String(props.value));
  const last = useRef(props.value);
  useEffect(() => {
    if (props.value !== last.current) {
      last.current = props.value;
      setDraft(props.value == null ? "" : String(props.value));
    }
  }, [props.value]);
  const parse = (txt: string): number | null | undefined => {
    const v = txt.trim();
    if (!v) return props.required ? undefined : null;
    const n = Number(v);
    if (!Number.isFinite(n)) return undefined;
    if ((props.min != null && n < props.min) || (props.max != null && n > props.max)) return undefined;
    return n;
  };
  const bad = parse(draft) === undefined;
  const ime = useComposedText(draft, v => {
    setDraft(v);
    const n = parse(v);
    if (n !== undefined) {
      last.current = n;
      props.onChange(n);
    }
  });
  return (
    <RacTextField
      value={ime.value}
      onChange={ime.change}
      aria-label={props.label}
      isInvalid={bad}
      className={s.text}
      style={props.width ? { flex: "none", width: props.width } : undefined}
    >
      <Input {...ime.events} className={`${s.textInput} num`} placeholder={props.placeholder} data-testid={props.testId}
        onBlur={() => { if (props.required && bad && props.value != null) setDraft(String(props.value)); }} />
    </RacTextField>
  );
}


export interface SuggestGroup {
  id: string;
  title: string;
  items: { id: string; label: string; detail?: string; lang?: string }[];
}

function SuggestReopen({ register }: { register: React.RefObject<(() => void) | null> }) {
  const state = useContext(ComboBoxStateContext);
  useLayoutEffect(() => {
    register.current = () => state?.open(null, "manual");
    return () => { register.current = null; };
  }, [state, register]);
  return null;
}

/**
 * 带分组建议的输入（范围行的「＋」，UI_PLAN §2.3）：聚焦即展开，按输入过滤（调用方过滤，``groups`` 是过滤后的）；
 * 选中一项 → ``onPick``，输入清空、继续可选下一项。空输入时按退格 → ``onBackspace``（移除最后一个条件块）。
 */
export function Suggest(props: {
  groups: SuggestGroup[];
  query: string;
  onQuery: (q: string) => void;
  onPick: (id: string) => void | false;
  onBackspace?: () => void;
  label: string;
  placeholder?: string;
  footer?: string;
  testId?: string;
  inputRef?: Ref<HTMLInputElement>;
}) {
  const reopen = useRef<(() => void) | null>(null);
  const ime = useComposedText(props.query, props.onQuery);
  return (
    <ComboBox
      aria-label={props.label}
      inputValue={ime.value}
      onInputChange={ime.change}
      selectedKey={null}
      onSelectionChange={(k) => {
        if (k == null) return;
        if (props.onPick(String(k)) === false) {
          requestAnimationFrame(() => reopen.current?.());
          return;
        }
        props.onQuery("");
      }}
      menuTrigger="focus"
      allowsEmptyCollection
      defaultFilter={() => true}
      className={s.suggest}
    >
      <SuggestReopen register={reopen} />
      <Input
        {...ime.events}
        ref={props.inputRef}
        className={s.suggestInput}
        placeholder={props.placeholder}
        spellCheck={false}
        autoComplete="off"
        data-testid={props.testId}
        onKeyDown={(e) => {
          if (e.key === "Backspace" && !props.query && props.onBackspace) props.onBackspace();
        }}
      />
      <Popover className={`${s.popover} ${s.suggestPop}`} offset={4} placement="bottom start">
        <ListBox className={s.listbox} data-testid={props.testId ? `${props.testId}-list` : undefined}>
          {props.groups.map((g) => (
            <ListBoxSection key={g.id} id={g.id} className={s.suggestSection}>
              <Header className={s.suggestHead}>{g.title}</Header>
              {g.items.map((it) => (
                <ListBoxItem key={it.id} id={it.id} className={s.option} textValue={it.label}>
                  <span lang={it.lang} data-user-data="">
                    {it.label}
                  </span>
                  {it.detail ? <span className={`${s.suggestDetail} num`}>{it.detail}</span> : null}
                </ListBoxItem>
              ))}
            </ListBoxSection>
          ))}
        </ListBox>
        {props.footer ? <div className={s.suggestFoot}>{props.footer}</div> : null}
      </Popover>
    </ComboBox>
  );
}
