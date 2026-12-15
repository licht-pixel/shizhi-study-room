/** A real select shows the full catalog, independent of the current model text. */
export function ModelPicker({ models, value, onChange, detecting = false }) {
  return (
    <div className="model-picker">
      <label className="field">
        <span>检测到的模型（展开选择）</span>
        <div className="model-select-wrap">
          <select
            aria-label="检测到的模型（展开选择）"
            value={models.includes(value) ? value : ""}
            onChange={(event) => {
              if (event.target.value) onChange(event.target.value);
            }}
            disabled={detecting || models.length === 0}
          >
            <option value="" disabled>
              {detecting
                ? "正在检测模型…"
                : models.length
                  ? `共 ${models.length} 个模型，请展开选择`
                  : "请先点击下方“检测已保存地址的模型”"}
            </option>
            {models.map((model) => (
              <option key={model} value={model}>
                {model}
              </option>
            ))}
          </select>
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none">
            <path
              d="m6 9 6 6 6-6"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </div>
      </label>
      <label className="field">
        <span>模型 ID（选择后自动填入，也可手动修改）</span>
        <input
          name="model"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder="选择上方模型，或填写服务商给出的模型 ID"
          maxLength={200}
        />
      </label>
      <p className="fineprint" role="status">
        {models.length
          ? `已检测到 ${models.length} 个模型。下拉列表显示全部模型，不受当前模型 ID 过滤；选择后请点击“保存配置”。`
          : "暂未加载模型列表。可检测后展开选择，也可直接填写模型 ID 并保存。"}
      </p>
    </div>
  );
}
