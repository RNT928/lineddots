/*
 *  Evidence: the indicators that add up to a scan verdict.
 *
 *  Copyright (C) 2021-2025 Cisco Systems, Inc. and/or its affiliates. All rights reserved.
 *
 *  This program is free software; you can redistribute it and/or modify
 *  it under the terms of the GNU General Public License version 2 as
 *  published by the Free Software Foundation.
 */

#include <string>
#include <vector>

#include "internal.h"

namespace {

/* Where and how one indicator was found. */
struct IndicatorMeta {
    const char *virname = nullptr; /* The engine owns this text. */
    size_t depth = 0;
    size_t object_id = 0;
};

/* Indicators in the order they arrived. One name can have many entries. */
struct IndicatorList {
    std::vector<std::pair<std::string, std::vector<IndicatorMeta>>> items;

    std::vector<IndicatorMeta> *find(const std::string &name)
    {
        for (auto &item : items) {
            if (item.first == name) {
                return &item.second;
            }
        }
        return nullptr;
    }

    void add(const std::string &name, const IndicatorMeta &meta)
    {
        std::vector<IndicatorMeta> *metas = find(name);
        if (metas == nullptr) {
            items.emplace_back(name, std::vector<IndicatorMeta>());
            metas = &items.back().second;
        }
        metas->push_back(meta);
    }

    void remove(const std::string &name)
    {
        for (size_t i = 0; i < items.size(); i++) {
            if (items[i].first != name) {
                continue;
            }
            if (!items[i].second.empty()) {
                items[i].second.pop_back();
            }
            if (items[i].second.empty()) {
                items.erase(items.begin() + static_cast<long>(i));
            }
            return;
        }
    }

    size_t count() const { return items.size(); }

    const IndicatorMeta *last() const
    {
        if (items.empty() || items.back().second.empty()) {
            return nullptr;
        }
        return &items.back().second.back();
    }

    const IndicatorMeta *at(size_t index) const
    {
        if (index >= items.size() || items[index].second.empty()) {
            return nullptr;
        }
        return &items[index].second.back();
    }
};

struct Evidence {
    IndicatorList strong;
    IndicatorList pua;
    IndicatorList weak;

    IndicatorList &of(IndicatorType type)
    {
        if (type == IndicatorType_PotentiallyUnwanted) {
            return pua;
        }
        if (type == IndicatorType_Weak) {
            return weak;
        }
        return strong;
    }

    const IndicatorList &of(IndicatorType type) const
    {
        if (type == IndicatorType_PotentiallyUnwanted) {
            return pua;
        }
        if (type == IndicatorType_Weak) {
            return weak;
        }
        return strong;
    }

    bool is_empty() const
    {
        return strong.items.empty() && pua.items.empty() && weak.items.empty();
    }
};

Evidence *self(evidence_t evidence)
{
    return static_cast<Evidence *>(evidence);
}

/* Copy the indicators of child into parent. The depth grows by one, unless the
 * child came from a normalized copy of the same layer. */
bool add_child(Evidence &parent, const Evidence &child, bool from_normalized, std::string &error)
{
    if (child.is_empty()) {
        error = "Child evidence must contain at least one indicator";
        return false;
    }

    const size_t step = from_normalized ? 0 : 1;

    const IndicatorType kinds[3] = {IndicatorType_Strong, IndicatorType_PotentiallyUnwanted, IndicatorType_Weak};
    for (IndicatorType kind : kinds) {
        for (const auto &item : child.of(kind).items) {
            for (const IndicatorMeta &meta : item.second) {
                IndicatorMeta copy = meta;
                copy.depth = meta.depth + step;
                parent.of(kind).add(item.first, copy);
            }
        }
    }

    return true;
}

} // namespace

extern "C" {

evidence_t evidence_new(void)
{
    return static_cast<evidence_t>(new Evidence());
}

void evidence_free(evidence_t evidence)
{
    delete self(evidence);
}

bool evidence_new_from_child(evidence_t child, evidence_t *evidence_out, bool from_normalized, FFIError **err)
{
    if (child == nullptr) {
        return lg::fail(err, "Child evidence is NULL");
    }
    if (evidence_out == nullptr) {
        return lg::fail(err, "evidence_out is NULL");
    }

    Evidence *created = new Evidence();
    std::string error;
    if (!add_child(*created, *self(child), from_normalized, error)) {
        delete created;
        return lg::fail(err, error);
    }

    *evidence_out = static_cast<evidence_t>(created);
    return true;
}

bool evidence_add_child_evidence(evidence_t evidence, evidence_t child, bool from_normalized, FFIError **err)
{
    if (evidence == nullptr) {
        return lg::fail(err, "evidence is NULL");
    }
    if (child == nullptr) {
        return lg::fail(err, "child evidence is NULL");
    }

    std::string error;
    if (!add_child(*self(evidence), *self(child), from_normalized, error)) {
        return lg::fail(err, error);
    }
    return true;
}

bool evidence_render_verdict(evidence_t evidence)
{
    if (evidence == nullptr) {
        return false;
    }
    Evidence *ours = self(evidence);
    return (ours->strong.count() + ours->pua.count()) > 0;
}

const char *evidence_get_last_alert(evidence_t evidence)
{
    if (evidence == nullptr) {
        return nullptr;
    }
    Evidence *ours = self(evidence);
    const IndicatorMeta *meta = ours->strong.last();
    if (meta == nullptr) {
        meta = ours->pua.last();
    }
    if (meta == nullptr) {
        return nullptr;
    }
    return meta->virname;
}

const char *evidence_get_indicator(evidence_t evidence, IndicatorType indicator_type, size_t index,
                                   size_t *out_depth, size_t *out_object_id)
{
    if (evidence == nullptr) {
        return nullptr;
    }

    const IndicatorMeta *meta = self(evidence)->of(indicator_type).at(index);
    if (meta == nullptr) {
        return nullptr;
    }

    if (out_depth != nullptr) {
        *out_depth = meta->depth;
    }
    if (out_object_id != nullptr) {
        *out_object_id = meta->object_id;
    }
    return meta->virname;
}

size_t evidence_num_alerts(evidence_t evidence)
{
    if (evidence == nullptr) {
        return 0;
    }
    Evidence *ours = self(evidence);
    return ours->strong.count() + ours->pua.count();
}

size_t evidence_num_indicators_type(evidence_t evidence, IndicatorType indicator_type)
{
    if (evidence == nullptr) {
        return 0;
    }
    return self(evidence)->of(indicator_type).count();
}

bool evidence_add_indicator(evidence_t evidence, const char *name, IndicatorType indicator_type,
                            size_t object_id, FFIError **err)
{
    if (name == nullptr) {
        return lg::fail(err, "evidence_add_indicator: name is NULL");
    }
    if (evidence == nullptr) {
        return lg::fail(err, "evidence_add_indicator: evidence is NULL");
    }

    IndicatorMeta meta;
    meta.virname = name;
    meta.depth = 0;
    meta.object_id = object_id;

    self(evidence)->of(indicator_type).add(lg::str(name), meta);
    return true;
}

bool evidence_remove_indicator(evidence_t evidence, const char *name, IndicatorType indicator_type, FFIError **err)
{
    if (name == nullptr) {
        return lg::fail(err, "evidence_remove_indicator: name is NULL");
    }
    if (evidence == nullptr) {
        return lg::fail(err, "evidence_remove_indicator: evidence is NULL");
    }

    self(evidence)->of(indicator_type).remove(lg::str(name));
    return true;
}

} // extern "C"
