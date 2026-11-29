package com.tencent.morefun.naruto.plugin.expeditionary.newExpedition.cmd
{
    import fixture.NativeCommand;

    public final class RequestDataCommand extends NativeCommand
    {
        public var operType:int;
        public var isAkey:Boolean;
        public var boxid:int;

        public function RequestDataCommand(operType:int)
        {
            this.operType = operType;
        }
    }
}
